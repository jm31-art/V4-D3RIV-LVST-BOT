// config.js v4 — Single source of truth
'use strict';

module.exports = {
  symbols:      ['R_10','R_25','R_50','R_75','R_100'],
  symbolLabels: { R_10:'Vol 10',R_25:'Vol 25',R_50:'Vol 50',R_75:'Vol 75',R_100:'Vol 100' },

  ws: { url:(id)=>`wss://ws.binaryws.com/websockets/v3?app_id=${id}`, pingMs:25000, reconnectBase:1500, reconnectMax:60000 },

  // ── DFA thresholds (tightened for positive EV only) ──────────────────
  dfa: {
    hotThreshold:   13.0,   // was 12 — tighter = fewer but higher-quality signals
    coldThreshold:   8.0,   // was 9.5 — only trade DIFFERS when truly cold
    windows:       [25,50,100],
    minConfirm:      2,
  },

  // ── Strategy EV params (payouts per Deriv's digit contracts) ──────────
  payouts: {
    DIGITEVEN:  0.95,   // net profit multiplier on stake
    DIGITODD:   0.95,
    DIGITOVER_2:0.30,   // barrier=2  (7/10 digits qualify)
    DIGITOVER_3:0.42,   // barrier=3  (6/10 qualify)
    DIGITOVER_4:0.55,   // barrier=4  (5/10 qualify)
    DIGITUNDER_5:0.55,  // barrier=5
    DIGITUNDER_7:0.42,  // barrier=7
    DIGITMATCH: 8.00,
    DIGITDIFF:  0.095,
  },

  // ── Minimum EV to place a trade (positive EV gating) ─────────────────
  minEV: 0.005,          // $0.005 per $1 stake minimum expected profit
  minConfidence: 0.68,   // raised from 0.65

  // ── Thompson Sampling ─────────────────────────────────────────────────
  bandit: {
    decayRate:       0.97,  // multiply α,β by this each session reset (forget old data slowly)
    minSamples:       10,   // minimum observations before trusting arm
    explorationEps:  0.05,  // 5% random exploration
  },

  // ── Logistic Regression ───────────────────────────────────────────────
  logReg: {
    lr:             0.02,   // learning rate
    l2:             0.001,  // L2 regularisation
    minSamples:       15,   // min trades before using model predictions
  },

  // ── Self-monitor ──────────────────────────────────────────────────────
  monitor: {
    circuitBreakerLosses: 3,    // consecutive losses → pause
    circuitBreakerPauseMs: 3 * 60 * 1000,  // 3-minute cooldown
    rollingWindow:       20,    // trades to assess performance
    minWinRateToTrade:  0.60,   // if recent win rate < 60%, tighten strategy
    regimeUniformMax:  10.8,    // if ALL digits < this → uniform market → skip
    regimeHotMin:      14.0,    // if any digit ≥ this → strong bias market
  },

  // ── Risk ──────────────────────────────────────────────────────────────
  risk: {
    mode:               process.env.RISK_MODE || 'kelly',  // NEW: kelly mode
    baseStake:          parseFloat(process.env.BASE_STAKE || '1.00'),
    maxMultiplier:      6,
    kellyFraction:      0.25,   // quarter-Kelly for safety
    dailyLossLimitPct:  0.08,   // tightened from 10%
    sessionProfitPct:   0.06,
    maxTradesPerDay:    200,
    maxConcurrentTrades:2,      // can trade 2 symbols simultaneously
  },

  // ── Strategy specific ─────────────────────────────────────────────────
  strategies: {
    differs:    { enabled:true, maxColdPct:8.0,  priority:1 },
    evenOdd:    { enabled:true, triggerEven:4, triggerOdd:5, priority:2 },
    over2:      { enabled:true, barrier:2, maxPct012:9.0, maxPct2:8.5, priority:2 },
    overUnder:  { enabled:true, overBarrier:3, underBarrier:7, priority:3 },
    streakBreak:{ enabled:true, priority:2 },
    markov:     { enabled:true, priority:3 },
    matches:    { enabled:true, minHotPct:15.0, minConfirmWindows:3, priority:5 },
  },

  streak:  { breakThreshold:4, minHistory:20 },
  markov:  { minTicks:200, hotTransition:0.18, coldTransition:0.05 },

  contract:     { duration:5, durationUnit:'t', currency:'USD', basis:'stake' },
  tickCacheSize:1000,
  autoStartTrading: process.env.AUTO_START_TRADING === 'true',
};
