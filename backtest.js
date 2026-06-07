// backtest.js v4 — ML-integrated walk-forward backtester
// Tests DFA + Streak + Markov + Thompson Sampling + Kelly EV gating
// Usage: node backtest.js
'use strict';

const dfa     = require('./digitAnalysis');
const streaks = require('./streakAnalysis');
const markov  = require('./markovChain');
const ml      = require('./ml');
const kelly   = require('./kelly');
const cfg     = require('./config');

// Approximate Deriv net-profit multipliers
const PAYOUT = { DIGITEVEN:0.95, DIGITODD:0.95, DIGITOVER_2:0.30, DIGITOVER_3:0.42,
                 DIGITOVER_4:0.55, DIGITUNDER_5:0.55, DIGITUNDER_7:0.42, DIGITMATCH:8.00, DIGITDIFF:0.095 };

function payout(ct, b) { return PAYOUT[`${ct}_${b}`] ?? PAYOUT[ct] ?? 0.42; }

function isWin(ct, b, outcome) {
  switch(ct){
    case 'DIGITEVEN':  return outcome % 2 === 0;
    case 'DIGITODD':   return outcome % 2 !== 0;
    case 'DIGITOVER':  return outcome > b;
    case 'DIGITUNDER': return outcome < b;
    case 'DIGITMATCH': return outcome === b;
    case 'DIGITDIFF':  return outcome !== b;
    default: return false;
  }
}

function genDigits(n, hotDigit=null, hotPct=0.15, coldDigit=null, coldPct=0.04) {
  const out = [];
  for(let i=0;i<n;i++){
    const r=Math.random();
    if(hotDigit  !== null && r < hotPct)              out.push(hotDigit);
    else if(coldDigit !== null && r < hotPct+coldPct) out.push(coldDigit);
    else out.push(Math.floor(Math.random()*10));
  }
  return out;
}

function runBacktest(digits, warmup=100, label='') {
  if(digits.length < warmup+50) return { error:'Insufficient data' };

  const mc     = markov.getInstance('_bt_'+label.replace(/\s/g,''));
  mc.build(digits.slice(0, warmup));

  // Per-strategy tracking
  const tally  = {};
  let balance=0, peak=0, maxDD=0, wS=0,lS=0, maxWS=0,maxLS=0;
  let evSkipped=0, totalEV=0;

  for(let i=warmup; i<digits.length-1; i++){
    const window  = digits.slice(0, i);
    const outcome = digits[i];
    if(i>0) mc.update(digits[i-1], digits[i]);

    // Collect all signals
    const dfaS = dfa.analyse(window);
    const sk   = streaks.analyse(window);
    const mkS  = mc.getSignal(digits[i-1]);
    const all  = [...dfaS, ...sk.signals, ...(mkS?[mkS]:[])];
    if(!all.length) continue;

    // Score with EV gating
    const scored = all.map(sig => {
      const adjP = ml.adjustedWinProb('_bt_'+label, sig, {
        hotPct: Math.max(...Object.values(dfa.freq(window,100))),
        coldPct: Math.min(...Object.values(dfa.freq(window,100))),
        streakLen: Math.max(sk.streaks.evenOdd?.length||0, sk.streaks.highLow?.length||0),
        lowRatio: sk.distribution.low/100, evenRatio: 0.5,
        markovConf: mkS?.winProb||0.1, signalCount: all.length, recentWinRate: 0.5
      });
      const evVal = kelly.ev(sig.contractType, sig.barrier, adjP);
      const kRes  = kelly.calculate(sig.contractType, sig.barrier, adjP, 1000);
      return { ...sig, adjWinProb: adjP, ev: evVal, stake: kRes.stake, shouldTrade: kRes.shouldTrade };
    }).filter(s => s.shouldTrade && s.ev > cfg.minEV).sort((a,b)=>b.ev-a.ev);

    if(!scored.length){ evSkipped++; continue; }

    const sig   = scored[0];
    const stake = sig.stake;
    const won   = isWin(sig.contractType, sig.barrier, outcome);
    const mult  = payout(sig.contractType, sig.barrier);
    const pnl   = won ? stake*mult : -stake;

    totalEV += sig.ev;
    balance += pnl;
    peak = Math.max(peak, balance);
    maxDD= Math.max(maxDD, peak-balance);

    if(won){ wS++; maxWS=Math.max(maxWS,wS); lS=0; }
    else   { lS++; maxLS=Math.max(maxLS,lS); wS=0; }

    ml.recordResult('_bt_'+label, sig, {}, won, pnl, stake, 'bt');

    const k = sig.strategy;
    if(!tally[k]) tally[k]={ n:0, w:0, pnl:0, ev:0 };
    tally[k].n++; tally[k].pnl+=pnl; tally[k].ev+=sig.ev;
    if(won) tally[k].w++;
  }

  const total = Object.values(tally).reduce((s,t)=>s+t.n,0);
  const wins  = Object.values(tally).reduce((s,t)=>s+t.w,0);
  const gp    = Object.values(tally).reduce((s,t)=>s+(t.pnl>0?t.pnl:0),0);
  const gl    = Object.values(tally).reduce((s,t)=>s+(t.pnl<0?Math.abs(t.pnl):0),0);

  return {
    label, totalDigits:digits.length, total, wins, evSkipped,
    winRate:      parseFloat((wins/(total||1)).toFixed(4)),
    netPnl:       parseFloat(balance.toFixed(4)),
    grossProfit:  parseFloat(gp.toFixed(4)),
    grossLoss:    parseFloat(gl.toFixed(4)),
    profitFactor: gl>0 ? parseFloat((gp/gl).toFixed(3)) : 'Inf',
    avgEV:        parseFloat((totalEV/(total||1)).toFixed(5)),
    maxDrawdown:  parseFloat(maxDD.toFixed(4)),
    maxWinStreak: maxWS, maxLossStreak: maxLS,
    stratSummary: Object.fromEntries(
      Object.entries(tally).map(([k,v])=>[k,{
        trades:v.n, wins:v.w,
        winRate:parseFloat((v.w/v.n).toFixed(4)),
        netPnl:parseFloat(v.pnl.toFixed(4)),
        avgEV:parseFloat((v.ev/v.n).toFixed(5)),
      }])
    ),
  };
}

// CLI runner
if(require.main === module){
  console.log('\n  D3RIV-DIG1T v4 ML Edition — Strategy Backtest\n');
  const scenarios = [
    { label:'Uniform random (baseline)',          digits:genDigits(4000) },
    { label:'Cold digit 3 (4%) + Hot digit 7 (17%)', digits:genDigits(4000,7,0.17,3,0.04) },
    { label:'Hot digit 4 (15%) — EVEN signal',    digits:genDigits(4000,4,0.15) },
    { label:'Hot digit 5 (15%) — ODD signal',     digits:genDigits(4000,5,0.15) },
    { label:'Hot even digit 6 (16%) — OVER3',     digits:genDigits(4000,6,0.16) },
  ];

  for(const sc of scenarios){
    const r = runBacktest(sc.digits, 100, sc.label);
    if(r.error){ console.error('  ERR', r.error); continue; }
    const pf = typeof r.profitFactor === 'number' ? r.profitFactor.toFixed(3) : r.profitFactor;
    console.log(`\n  ── ${r.label}`);
    console.log(`     Trades: ${r.total} | EV-skipped: ${r.evSkipped} | WinRate: ${(r.winRate*100).toFixed(1)}%`);
    console.log(`     Net P&L: $${r.netPnl.toFixed(2)} | PF: ${pf} | AvgEV: ${(r.avgEV*100).toFixed(2)}c`);
    console.log(`     MaxDD: $${r.maxDrawdown.toFixed(2)} | MaxWS: ${r.maxWinStreak} | MaxLS: ${r.maxLossStreak}`);
    for(const [s,t] of Object.entries(r.stratSummary)){
      console.log(`       ${s.padEnd(14)} n=${String(t.trades).padStart(4)} wr=${(t.winRate*100).toFixed(1).padStart(5)}% pnl=$${t.netPnl.toFixed(2).padStart(8)} avgEV=${(t.avgEV*100).toFixed(2)}c`);
    }
  }
  console.log('\n  NOTE: Random baseline tests EV-gating maths.');
  console.log('  On real Deriv data with genuine digit bias the EV is higher.\n');
}

module.exports = { runBacktest, genDigits };
