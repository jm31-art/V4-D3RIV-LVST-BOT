// derivBot.js v4 — Autonomous ML-driven trading engine
'use strict';

require('dotenv').config();
const WebSocket     = require('ws');
const cron          = require('node-cron');
const cfg           = require('./config');
const db            = require('./db');
const risk          = require('./riskManager');
const signalEngine  = require('./signalEngine');
const ml            = require('./ml');
const monitor       = require('./selfMonitor');
const markov        = require('./markovChain');
const contracts     = require('./contracts');
const dfa           = require('./digitAnalysis');
const streaks       = require('./streakAnalysis');

// ── Module state ──────────────────────────────────────────────────────────
let ws             = null;
let reconnectMs    = cfg.ws.reconnectBase;
let authorized     = false;
let tradingEnabled = false;
let emitFn         = null;
let haltAlerted    = false;

const symState = {};
for (const sym of cfg.symbols) {
  symState[sym] = { openProposalId: null, openContractId: null, lastDecision: null, tickCount: 0 };
}
const pending = new Map();   // reqId → { sym, decision }
const open    = new Map();   // contractId → { sym, decision }

// Track last trade features per symbol for ML feedback
const lastFeatures = new Map();
const lastStates   = new Map();

// ── Exports ───────────────────────────────────────────────────────────────
module.exports = {
  connect,
  startTrading()  { tradingEnabled = true; haltAlerted = false; _emit('botStatus', _status()); log('Trading STARTED'); },
  stopTrading()   { tradingEnabled = false; _emit('botStatus', _status()); log('Trading STOPPED'); },
  setEmitter(fn)  { emitFn = fn; },
  isConnected()   { return ws?.readyState === WebSocket.OPEN; },
  isAuthorized()  { return authorized; },
  isTrading()     { return tradingEnabled; },
  getRiskStats()  { return risk.stats(); },
  getMonitorStats(){ return monitor.getStats(); },
  getMLStats(sym) { return ml.getStats(sym); },
};

// ── Connection ─────────────────────────────────────────────────────────────
function connect() {
  const appId = process.env.DERIV_APP_ID || '110873';
  log(`Connecting to Deriv (app_id=${appId})`);
  ws = new WebSocket(cfg.ws.url(appId));
  ws.on('open',    _onOpen);
  ws.on('close',   _onClose);
  ws.on('error',   _onError);
  ws.on('message', _onMsg);
}

function _onOpen() {
  reconnectMs = cfg.ws.reconnectBase;
  const token = process.env.TRADING_MODE === 'live' ? process.env.LIVE_API_TOKEN : process.env.DEMO_API_TOKEN;
  _send({ authorize: token });
}

function _onClose() {
  authorized = false;
  log(`WS closed — reconnecting in ${reconnectMs}ms`, 'warn');
  _emit('botStatus', _status());
  setTimeout(connect, reconnectMs);
  reconnectMs = Math.min(reconnectMs * 2, cfg.ws.reconnectMax);
}

function _onError(e) { log(`WS error: ${e.message}`, 'error'); }

// ── Message router ─────────────────────────────────────────────────────────
function _onMsg(raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  if (msg.error) { _onApiError(msg); return; }
  switch (msg.msg_type) {
    case 'authorize':               _onAuth(msg);    break;
    case 'balance':                 _onBalance(msg); break;
    case 'tick':                    _onTick(msg);    break;
    case 'proposal':                _onProposal(msg);break;
    case 'buy':                     _onBuy(msg);     break;
    case 'proposal_open_contract':  _onSettle(msg);  break;
  }
}

// ── Handlers ──────────────────────────────────────────────────────────────
function _onAuth(msg) {
  if (!msg.authorize) { log('Auth FAILED — check token', 'error'); return; }
  authorized = true;
  log(`Authorized: ${msg.authorize.loginid} (${msg.authorize.currency})`);
  _emit('botStatus', _status());
  _send({ balance: 1, subscribe: 1 });
  for (const sym of cfg.symbols) _send({ ticks: sym, subscribe: 1 });
  _send({ proposal_open_contract: 1, subscribe: 1 });
  if (cfg.autoStartTrading) { tradingEnabled = true; log('Auto-start: trading enabled'); }
}

function _onBalance(msg) {
  const b = parseFloat(msg.balance.balance);
  risk.updateBalance(b);
  _emit('balance', { balance: b, currency: msg.balance.currency });
}

function _onTick(msg) {
  const { symbol: sym, quote, epoch } = msg.tick;
  const price     = parseFloat(quote);
  const lastDigit = msg.tick.last_digit !== undefined
    ? msg.tick.last_digit
    : parseInt(price.toFixed(2).replace('.','').slice(-1));

  db.addTick(sym, lastDigit);
  const st = symState[sym];
  st.tickCount++;

  // Update Markov chain online
  const digits = db.getDigits(sym, cfg.tickCacheSize);
  if (digits.length >= 2) markov.getInstance(sym).update(digits[digits.length - 2], lastDigit);

  // Feed freq map to monitor for regime detection
  if (digits.length >= 25) {
    const freq = dfa.freq(digits, 100);
    monitor.onFreq(sym, freq);
  }

  _emit('tick', { sym, price, lastDigit, ts: epoch });

  // Broadcast analysis every 3 ticks
  if (st.tickCount % 3 === 0) _emitAnalysis(sym, digits, lastDigit);

  // ── Trading logic ──────────────────────────────────────────────────────
  if (!tradingEnabled || !authorized) return;

  // Circuit breaker check
  const canTrade = monitor.canTrade(sym);
  if (!canTrade.ok) return;

  // Only one open contract/proposal per symbol at a time
  if (st.openContractId || st.openProposalId) return;

  // Safety checks
  const riskStats = risk.stats();
  if (riskStats.halted) {
    if (!haltAlerted) {
      haltAlerted = true;
      log(`Trading paused: ${riskStats.haltReason}`, 'warn');
      _emit('botStatus', { ..._status(), haltReason: riskStats.haltReason });
    }
    return;
  }
  haltAlerted = false;

  if (digits.length < 100) return;

  // ── Signal evaluation ─────────────────────────────────────────────────
  const decision = signalEngine.evaluate(sym, digits, lastDigit, riskStats.balance);
  if (!decision) return;

  const stake = risk.nextStake(decision.stake);
  if (stake <= 0) return;

  st.lastDecision = decision;
  lastFeatures.set(sym, decision.mlFeatures);
  lastStates.set(sym, decision.state);

  _emit('signal', {
    sym,
    label:       decision.signal.label,
    contractType:decision.signal.contractType,
    barrier:     decision.signal.barrier,
    strategy:    decision.signal.strategy,
    confidence:  decision.signal.confidence,
    adjWinProb:  decision.adjWinProb,
    ev:          decision.ev,
    kelly:       decision.kelly,
    reasoning:   decision.signal.reasoning,
    regime:      decision.regime,
    allScored:   decision.allScored,
  });

  try {
    const reqId = contracts.sendProposal(ws, decision.signal.contractType, sym, stake, decision.signal.barrier);
    st.openProposalId = reqId;
    pending.set(reqId, { sym, decision, stake });
    log(`[${sym}] Proposal → ${decision.signal.label} stake=$${stake} EV=${decision.ev.toFixed(4)} conf=${(decision.adjWinProb*100).toFixed(0)}%`);
  } catch (e) {
    log(`[${sym}] Proposal error: ${e.message}`, 'error');
    st.openProposalId = null;
  }
}

function _onProposal(msg) {
  if (!msg.proposal) return;
  const meta = pending.get(msg.req_id);
  if (!meta) return;
  const ask = parseFloat(msg.proposal.ask_price);
  if (ask <= 0 || ask > meta.stake * 3) {
    symState[meta.sym].openProposalId = null;
    pending.delete(msg.req_id);
    return;
  }
  contracts.buyContract(ws, msg.proposal.id, ask);
}

function _onBuy(msg) {
  if (!msg.buy) return;
  const cid = msg.buy.contract_id?.toString();
  let meta = null, key = null;
  for (const [k, m] of pending.entries()) { meta = m; key = k; break; }
  if (!meta) return;
  pending.delete(key);

  const { sym, decision } = meta;
  const buyPrice = msg.buy.buy_price;
  symState[sym].openProposalId = null;
  symState[sym].openContractId = cid;
  open.set(cid, { sym, decision, stake: buyPrice });

  db.openTrade(cid, sym, decision.signal.contractType, decision.signal.barrier,
    buyPrice, decision.signal.strategy, decision.signal.reasoning);

  _emit('trade', {
    action:'open', contractId:cid, sym,
    label:contracts.label(decision.signal.contractType, decision.signal.barrier),
    contractType:decision.signal.contractType, barrier:decision.signal.barrier,
    stake:buyPrice, strategy:decision.signal.strategy,
    confidence:decision.signal.confidence, adjWinProb:decision.adjWinProb,
    ev:decision.ev, kelly:decision.kelly,
    reasoning:decision.signal.reasoning, ts:new Date().toISOString(),
  });
  log(`[${sym}] Opened ${cid} | ${decision.signal.label} EV=${decision.ev.toFixed(4)}`);
}

function _onSettle(msg) {
  const poc = msg.proposal_open_contract;
  if (!poc || !poc.is_sold) return;

  const cid  = poc.contract_id?.toString();
  const meta = open.get(cid);
  if (!meta) return;
  open.delete(cid);

  const { sym, decision, stake } = meta;
  symState[sym].openContractId = null;

  const profit = parseFloat((poc.profit || 0).toFixed(2));
  const isWin  = profit > 0;

  // ── Update all learning systems ────────────────────────────────────────
  risk.onResult(isWin, profit);
  monitor.onTrade(sym, isWin, profit);

  const features = lastFeatures.get(sym) || {};
  const state    = lastStates.get(sym)   || 'unknown';
  ml.recordResult(sym, decision.signal, features, isWin, profit, stake, state);

  db.closeTrade(cid, poc.payout, profit, isWin);

  const rStats = risk.stats();
  const mStats = monitor.getStats();

  _emit('trade', {
    action:'close', contractId:cid, sym,
    label:contracts.label(poc.contract_type, decision.signal.barrier),
    contractType:poc.contract_type, barrier:decision.signal.barrier,
    stake, payout:poc.payout, profit, isWin,
    strategy:decision.signal.strategy, status:isWin?'won':'lost',
    ts:new Date().toISOString(), riskStats:rStats,
  });
  _emit('equityCurve',  db.getEquityCurve());
  _emit('mlStats',      ml.getStats(sym));
  _emit('monitorStats', mStats);

  log(`[${sym}] ${isWin?'✅ WIN':'❌ LOSS'} $${profit} | ${decision.signal.label} | EV=${decision.ev.toFixed(4)}`);
}

function _onApiError(msg) {
  const { code, message } = msg.error;
  log(`API [${code}]: ${message}`, 'error');
  _emit('apiError', { code, message });
  if (msg.req_id && pending.has(msg.req_id)) {
    const m = pending.get(msg.req_id);
    symState[m.sym].openProposalId = null;
    pending.delete(msg.req_id);
  }
  if (code === 'AuthorizationRequired') {
    authorized = false;
    _send({ authorize: process.env.DEMO_API_TOKEN });
  }
}

// ── Analysis broadcast ─────────────────────────────────────────────────────
function _emitAnalysis(sym, digits, lastDigit) {
  const freqMap   = dfa.freq(digits, 100);
  const freqMap25 = dfa.freq(digits, 25);
  const classify  = dfa.classify(digits, 100);
  const sk        = streaks.analyse(digits);
  const matrix    = markov.getInstance(sym).getMatrix();
  _emit('analysis', {
    sym, lastDigit, freqMap, freqMap25, classify,
    streaks: sk.streaks, distribution: sk.distribution,
    markovMatrix: matrix, markovSize: markov.getInstance(sym).sampleSize,
    tickCount: db.getTickCount(sym), regime: monitor.regime(sym),
  });
}

// ── Monitor event listeners ────────────────────────────────────────────────
monitor.on('circuitBreaker', d => { log(`[${d.sym}] 🔴 Circuit breaker: ${d.reason} — pause until ${d.resumeAt}`, 'warn'); _emit('alert', { type:'circuitBreaker', ...d }); });
monitor.on('circuitReset',   d => { log(`[${d.sym}] 🟢 Circuit breaker reset — resuming`, 'info'); _emit('alert', { type:'circuitReset', ...d }); });
monitor.on('regimeChange',   d => { log(`[${d.sym}] Market regime → ${d.regime} (max=${d.max.toFixed(1)}%)`); _emit('regimeChange', d); });
monitor.on('thresholdAdapt', d => { log(`Thresholds adapted: cold=${d.coldThreshold} hot=${d.hotThreshold} minConf=${d.minConfidence}`); _emit('thresholdAdapt', d); });

// ── Utilities ──────────────────────────────────────────────────────────────
function _status() { return { connected:module.exports.isConnected(), authorized, trading:tradingEnabled, mode:process.env.TRADING_MODE||'demo' }; }
function _send(p)  { if (ws?.readyState===WebSocket.OPEN) ws.send(JSON.stringify(p)); }
function _emit(ev, d) { if (emitFn) emitFn(ev, d); }
function log(msg, level='info') {
  const ts=new Date().toISOString();
  (level==='error'?console.error:level==='warn'?console.warn:console.log)(`[${ts}] [${level.toUpperCase()}] ${msg}`);
  _emit('log',{level,msg,ts});
}

// ── Scheduled tasks ────────────────────────────────────────────────────────
setInterval(() => _send({ ping: 1 }), cfg.ws.pingMs);
cron.schedule('0 0 * * *', () => { risk.resetDaily(); db.resetDaily(); log('Daily counters reset'); });
