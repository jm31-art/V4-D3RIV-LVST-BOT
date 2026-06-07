// ml.js — Machine Learning Engine (pure JS, zero dependencies)
// Three complementary models that improve autonomously with every trade:
//
//  1. Thompson Sampling Multi-Armed Bandit
//     Each (strategy × contractType) pair is an "arm".
//     Beta(α,β) posterior — samples improve as trades accumulate.
//     Automatically routes to the best-performing strategy per symbol.
//
//  2. Online Logistic Regression
//     Learns P(win | market_features) from every settled trade.
//     8 normalised features → sigmoid → win probability.
//     Stochastic gradient descent update after each result.
//
//  3. Q-Learning (tabular)
//     State: (regime × dominant_class × streak_class)
//     Action: strategy choice
//     Reward: signed profit / stake
//     ε-greedy exploration, decaying over time.
//
// All three models are queried and their outputs blended to produce a
// final adjusted win-probability that the signal engine uses for EV/Kelly.
'use strict';

const cfg = require('./config');
const { bandit: BC, logReg: LC } = cfg;

// ── Utilities ─────────────────────────────────────────────────────────────

/** Standard-normal sample (Box-Muller) */
function randn() {
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Gamma(shape,1) via Marsaglia-Tsang method */
function sampleGamma(shape) {
  if (shape < 1) return sampleGamma(1 + shape) * Math.pow(Math.random(), 1 / shape);
  const d = shape - 1 / 3, c = 1 / Math.sqrt(9 * d);
  while (true) {
    let x, v;
    do { x = randn(); v = 1 + c * x; } while (v <= 0);
    v = v * v * v;
    const u = Math.random();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

/** Sample from Beta(α,β) distribution using Gamma method */
function sampleBeta(alpha, beta) {
  const x = sampleGamma(Math.max(0.01, alpha));
  const y = sampleGamma(Math.max(0.01, beta));
  return x / (x + y);
}

function sigmoid(z) { return 1 / (1 + Math.exp(-Math.max(-500, Math.min(500, z)))); }

// ── 1. Thompson Sampling Bandit ──────────────────────────────────────────

class ThompsonBandit {
  constructor() {
    // arms[key] = { alpha:number, beta:number, n:number }
    this.arms = new Map();
  }

  _key(strategy, contractType) { return `${strategy}:${contractType}`; }

  _getArm(key) {
    if (!this.arms.has(key)) this.arms.set(key, { alpha: 1, beta: 1, n: 0 });
    return this.arms.get(key);
  }

  /** Sample the current win-probability estimate for an arm */
  sample(strategy, contractType) {
    const arm = this._getArm(this._key(strategy, contractType));
    return sampleBeta(arm.alpha, arm.beta);
  }

  /** True posterior mean (exploit) */
  mean(strategy, contractType) {
    const arm = this._getArm(this._key(strategy, contractType));
    return arm.alpha / (arm.alpha + arm.beta);
  }

  /** Update arm after a trade result */
  update(strategy, contractType, isWin) {
    const arm = this._getArm(this._key(strategy, contractType));
    if (isWin) arm.alpha++;
    else       arm.beta++;
    arm.n++;
  }

  /** Apply time-decay to slowly forget old data (call once per session) */
  decay() {
    for (const arm of this.arms.values()) {
      arm.alpha = Math.max(1, arm.alpha * BC.decayRate);
      arm.beta  = Math.max(1, arm.beta  * BC.decayRate);
    }
  }

  /** Return sorted summary for dashboard */
  getSummary() {
    const rows = [];
    for (const [key, arm] of this.arms.entries()) {
      const [strategy, contractType] = key.split(':');
      rows.push({
        key, strategy, contractType,
        alpha: parseFloat(arm.alpha.toFixed(1)),
        beta:  parseFloat(arm.beta.toFixed(1)),
        n:     arm.n,
        mean:  parseFloat((arm.alpha / (arm.alpha + arm.beta)).toFixed(4)),
        ci95:  _betaCI95(arm.alpha, arm.beta),
      });
    }
    return rows.sort((a, b) => b.mean - a.mean);
  }

  hasSufficientData(strategy, contractType) {
    return this._getArm(this._key(strategy, contractType)).n >= BC.minSamples;
  }
}

function _betaCI95(a, b) {
  // Approximate 95% CI using normal approximation of Beta
  const mean = a / (a + b);
  const v    = (a * b) / ((a + b) ** 2 * (a + b + 1));
  const se   = Math.sqrt(v);
  return [parseFloat(Math.max(0, mean - 1.96 * se).toFixed(4)), parseFloat(Math.min(1, mean + 1.96 * se).toFixed(4))];
}

// ── 2. Online Logistic Regression ────────────────────────────────────────

class LogisticRegression {
  constructor(nFeatures = 8) {
    this.w = new Array(nFeatures + 1).fill(0);  // +1 for bias
    this.n = 0;
  }

  /** Predict P(win) from feature vector */
  predict(features) {
    const z = this.w[0] + features.reduce((s, f, i) => s + this.w[i + 1] * f, 0);
    return sigmoid(z);
  }

  /** SGD update after observing outcome */
  update(features, isWin) {
    const pred = this.predict(features);
    const err  = (isWin ? 1 : 0) - pred;
    const lr   = LC.lr / Math.max(1, Math.sqrt(this.n + 1));  // decaying LR

    // Bias update
    this.w[0] += lr * err;

    // Feature weights
    features.forEach((f, i) => {
      this.w[i + 1] += lr * (err * f - LC.l2 * this.w[i + 1]);
    });

    this.n++;
  }

  get trained() { return this.n >= LC.minSamples; }

  getSummary() {
    return {
      trained: this.trained, n: this.n,
      weights: this.w.map(v => parseFloat(v.toFixed(4))),
    };
  }
}

// ── 3. Q-Learning ─────────────────────────────────────────────────────────

class QLearning {
  constructor() {
    this.Q    = new Map();   // "state:action" → Q-value
    this.lr   = 0.1;
    this.gamma= 0.0;         // no lookahead (episodic, 1-tick trades)
    this.eps  = 0.10;        // exploration rate (decays)
    this.steps= 0;
  }

  _key(state, action) { return `${state}:${action}`; }

  /** Get Q-value (default 0) */
  get(state, action) { return this.Q.get(this._key(state, action)) ?? 0; }

  /** ε-greedy action selection */
  selectAction(state, actions) {
    this.steps++;
    // Decay ε
    const eps = Math.max(0.02, this.eps * Math.pow(0.9995, this.steps));
    if (Math.random() < eps) return actions[Math.floor(Math.random() * actions.length)];
    // Exploit: return action with highest Q
    return actions.reduce((best, a) => this.get(state, a) > this.get(state, best) ? a : best, actions[0]);
  }

  /** Update Q-table after trade result */
  update(state, action, reward) {
    const key     = this._key(state, action);
    const current = this.Q.get(key) ?? 0;
    this.Q.set(key, current + this.lr * (reward - current));
  }

  getTopActions(state, actions, topN = 3) {
    return actions
      .map(a => ({ action: a, q: this.get(state, a) }))
      .sort((x, y) => y.q - x.q)
      .slice(0, topN);
  }
}

// ── Feature extraction ────────────────────────────────────────────────────

/**
 * Extract normalised feature vector [0,1]^8 from market state.
 *
 * F0: hotPct / 20            (hot digit strength)
 * F1: (10 - coldPct) / 10    (cold digit depth)
 * F2: streakLen / 10         (current streak intensity)
 * F3: |lowRatio - 0.5| * 2   (low/high imbalance)
 * F4: |evenRatio - 0.5| * 2  (even/odd imbalance)
 * F5: markovConf             (Markov transition confidence)
 * F6: signalCount / 5        (number of agreeing signals)
 * F7: recentWinRate          (last 20 trades win rate — 0 if unknown)
 */
function extractFeatures({ hotPct=10, coldPct=10, streakLen=0,
  lowRatio=0.5, evenRatio=0.5, markovConf=0.1, signalCount=1, recentWinRate=0.5 }) {
  return [
    Math.min(1, hotPct / 20),
    Math.min(1, (10 - coldPct) / 10),
    Math.min(1, streakLen / 10),
    Math.min(1, Math.abs(lowRatio - 0.5) * 2),
    Math.min(1, Math.abs(evenRatio - 0.5) * 2),
    Math.min(1, markovConf),
    Math.min(1, signalCount / 5),
    Math.min(1, recentWinRate),
  ];
}

// ── Q-Learning state encoder ──────────────────────────────────────────────

function encodeState(regime, dominantClass, streakClass) {
  return `${regime}|${dominantClass}|${streakClass}`;
}

// ── Per-symbol ML instance factory ───────────────────────────────────────

const instances = new Map();

function getInstance(symbol) {
  if (!instances.has(symbol)) {
    instances.set(symbol, {
      bandit: new ThompsonBandit(),
      logReg: new LogisticRegression(8),
      qlearn: new QLearning(),
    });
  }
  return instances.get(symbol);
}

/**
 * Get ML-adjusted win probability for a signal.
 *
 * Blends:
 *  - Raw signal win probability (50%)
 *  - Thompson Sampling posterior mean (20%)
 *  - Logistic regression prediction (30%, once trained)
 */
function adjustedWinProb(symbol, signal, features) {
  const ml = getInstance(symbol);

  const tsProb = ml.bandit.hasSufficientData(signal.strategy, signal.contractType)
    ? ml.bandit.mean(signal.strategy, signal.contractType)
    : signal.winProb;

  const lrProb = ml.logReg.trained
    ? ml.logReg.predict(extractFeatures(features))
    : signal.winProb;

  // Weighted blend
  const rawW = 0.50, tsW = 0.20, lrW = 0.30;
  const adjusted = rawW * signal.winProb + tsW * tsProb + lrW * lrProb;
  return Math.min(0.99, Math.max(0.01, adjusted));
}

/**
 * Update all models after a trade result.
 */
function recordResult(symbol, signal, features, isWin, profit, stake, state) {
  const ml = getInstance(symbol);

  // 1. Thompson Sampling
  ml.bandit.update(signal.strategy, signal.contractType, isWin);

  // 2. Logistic Regression
  ml.logReg.update(extractFeatures(features), isWin);

  // 3. Q-Learning
  const reward = profit / stake;  // normalised reward
  ml.qlearn.update(state, signal.strategy, reward);
}

/**
 * Q-Learning action recommendation (which strategy family to prefer).
 */
function qRecommend(symbol, state, availableStrategies) {
  const ml = getInstance(symbol);
  return ml.qlearn.selectAction(state, availableStrategies);
}

/**
 * Get full ML stats for dashboard.
 */
function getStats(symbol) {
  const ml = getInstance(symbol);
  return {
    bandit: ml.bandit.getSummary(),
    logReg: ml.logReg.getSummary(),
    qSteps: ml.qlearn.steps,
    eps:    parseFloat(Math.max(0.02, 0.10 * Math.pow(0.9995, ml.qlearn.steps)).toFixed(4)),
  };
}

module.exports = { getInstance, adjustedWinProb, recordResult, qRecommend, encodeState, extractFeatures, getStats };
