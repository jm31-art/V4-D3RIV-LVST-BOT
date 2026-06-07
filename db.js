// db.js — In-memory data store (Render-safe, no native deps, no file I/O)
'use strict';
const { tickCacheSize, symbols } = require('./config');

// ── Tick cache ────────────────────────────────────────────────────────────
const ticks = {};   // symbol → number[] (last_digit, oldest first)
for (const s of symbols) ticks[s] = [];

// ── Trades ────────────────────────────────────────────────────────────────
const tradeMap  = new Map();   // contractId → trade
const tradeLog  = [];          // ordered newest first, capped at 500

// ── Daily stats ───────────────────────────────────────────────────────────
const daily = { total: 0, wins: 0, losses: 0, grossProfit: 0, grossLoss: 0, netPnl: 0 };

// ── Equity curve ──────────────────────────────────────────────────────────
const equity = [];  // [{ ts, pnl }] — running P&L snapshots

module.exports = {

  // ── Ticks ───────────────────────────────────────────────────────────────

  addTick(symbol, lastDigit) {
    if (!ticks[symbol]) ticks[symbol] = [];
    ticks[symbol].push(lastDigit);
    if (ticks[symbol].length > tickCacheSize) ticks[symbol].shift();
  },

  getDigits(symbol, limit = 100) {
    return (ticks[symbol] || []).slice(-limit);
  },

  getTickCount(symbol) {
    return (ticks[symbol] || []).length;
  },

  // ── Trades ──────────────────────────────────────────────────────────────

  openTrade(contractId, symbol, contractType, barrier, stake, strategy, reasoning) {
    const t = {
      contractId, symbol, contractType,
      barrier: barrier ?? null,
      stake, strategy, reasoning,
      openedAt: Date.now(), closedAt: null,
      payout: null, profit: null, isWin: null,
      status: 'open',
    };
    tradeMap.set(contractId, t);
    tradeLog.unshift(t);
    if (tradeLog.length > 500) tradeLog.pop();
  },

  closeTrade(contractId, payout, profit, isWin) {
    const t = tradeMap.get(contractId);
    if (t) {
      Object.assign(t, { payout, profit, isWin, closedAt: Date.now(), status: 'closed' });
    }
    daily.total++;
    if (isWin) { daily.wins++; daily.grossProfit += profit; }
    else        { daily.losses++; daily.grossLoss += Math.abs(profit); }
    daily.netPnl += profit;
    equity.push({ ts: Date.now(), pnl: parseFloat(daily.netPnl.toFixed(2)) });
    if (equity.length > 200) equity.shift();
  },

  // ── Reads ───────────────────────────────────────────────────────────────

  getRecentTrades(limit = 50) { return tradeLog.slice(0, limit); },
  getOpenTrades()              { return tradeLog.filter(t => t.status === 'open'); },
  getDailyStats()              { return { ...daily }; },
  getEquityCurve()             { return [...equity]; },
  resetDaily() {
    Object.assign(daily, { total:0, wins:0, losses:0, grossProfit:0, grossLoss:0, netPnl:0 });
    equity.length = 0;
  },
};
