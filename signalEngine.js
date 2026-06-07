// signalEngine.js — Master Signal Aggregation & Trade Decision Engine
// Combines DFA + Streak + Markov → ML scoring → EV gating → Kelly sizing
// Returns a fully-evaluated TradeDecision or null if no trade is warranted.
'use strict';

const cfg     = require('./config');
const dfa     = require('./digitAnalysis');
const streaks = require('./streakAnalysis');
const markov  = require('./markovChain');
const ml      = require('./ml');
const kelly   = require('./kelly');
const monitor = require('./selfMonitor');

/**
 * Evaluate all signals for a symbol and return the best trade decision.
 *
 * @param {string}   sym
 * @param {number[]} digits     — full digit history for this symbol
 * @param {number}   lastDigit
 * @param {number}   balance
 * @returns {TradeDecision|null}
 */
function evaluate(sym, digits, lastDigit, balance) {
  if (digits.length < 100) return null;

  // ── 1. Collect raw signals ───────────────────────────────────────────
  const dfaSigs   = dfa.analyse(digits);
  const strResult = streaks.analyse(digits);
  const mkSig     = markov.getInstance(sym).getSignal(lastDigit);
  const allRaw    = [
    ...dfaSigs,
    ...strResult.signals,
    ...(mkSig ? [mkSig] : []),
  ];
  if (!allRaw.length) return null;

  // ── 2. Build market context ──────────────────────────────────────────
  const freqMap   = dfa.freq(digits, 100);
  const hotPct    = Math.max(...Object.values(freqMap));
  const coldPct   = Math.min(...Object.values(freqMap));
  const dist      = strResult.distribution;
  const sk        = strResult.streaks;
  const streakLen = Math.max(
    sk.evenOdd?.length || 0,
    sk.highLow?.length || 0
  );
  const mkConf    = mkSig?.winProb || 0.1;
  const wr        = monitor.recentWinRate(sym) ?? 0.5;
  const signalCount = allRaw.length;

  const featureCtx = {
    hotPct, coldPct, streakLen,
    lowRatio:    dist.low / 100,
    evenRatio:   0.5,             // updated below if we have freq
    markovConf:  mkConf,
    signalCount, recentWinRate: wr,
  };

  // ── 3. Score each signal ──────────────────────────────────────────────
  const thresholds = monitor.thresholds();
  const scored     = allRaw
    .map(sig => {
      // ML-adjusted win probability
      const adjProb = ml.adjustedWinProb(sym, sig, featureCtx);

      // Expected value (per $1 stake)
      const evVal   = kelly.ev(sig.contractType, sig.barrier, adjProb);

      // Kelly stake
      const kel     = kelly.calculate(sig.contractType, sig.barrier, adjProb, balance);

      // Composite score: confidence × EV × (1 if positive EV else 0)
      const score   = evVal > cfg.minEV
        ? sig.confidence * (1 + Math.max(0, evVal) * 5)
        : -1;

      return { ...sig, adjWinProb: adjProb, ev: evVal, kellyResult: kel, score };
    })
    .filter(s => s.score > 0 && s.ev > cfg.minEV && s.kellyResult.shouldTrade)
    .filter(s => s.adjWinProb >= thresholds.minConfidence * 0.9)   // ML threshold
    .sort((a, b) => b.score - a.score);

  if (!scored.length) return null;

  const best = scored[0];

  // ── 4. Q-learning state + recommendation ─────────────────────────────
  const regime     = monitor.regime(sym);
  const dominant   = hotPct >= cfg.dfa.hotThreshold ? 'hot' : coldPct <= cfg.dfa.coldThreshold ? 'cold' : 'neutral';
  const streakCls  = streakLen >= cfg.streak.breakThreshold ? 'streak' : 'nostreak';
  const state      = ml.encodeState(regime, dominant, streakCls);

  // Q-learning suggestion (may differ from top-scored signal)
  const strats     = [...new Set(allRaw.map(s => s.strategy))];
  const qStrat     = ml.qRecommend(sym, state, strats);

  return {
    sym,
    signal:      best,
    allScored:   scored.slice(0, 5),
    stake:       best.kellyResult.stake,
    ev:          best.ev,
    kelly:       best.kellyResult.kelly,
    adjWinProb:  best.adjWinProb,
    state,
    qStrategy:   qStrat,
    regime,
    mlFeatures:  featureCtx,
  };
}

module.exports = { evaluate };
