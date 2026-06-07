// markovChain.js — Online Markov Transition Matrix
// Tracks P(digit_j | digit_i) for all i,j in {0..9}
// Generates MATCH/DIFFERS signals when transitions are strongly biased
'use strict';

const cfg = require('./config');
const { markov: MC } = cfg;

class MarkovChain {
  constructor() {
    this._reset();
  }

  _reset() {
    // counts[i][j] = number of times digit j followed digit i
    this.counts = Array.from({ length: 10 }, () => Array(10).fill(0));
    this.rowTotals = Array(10).fill(0);
    this.total = 0;
  }

  /** Feed a complete digit array (rebuilds from scratch) */
  build(digits) {
    this._reset();
    for (let i = 1; i < digits.length; i++) {
      this.update(digits[i - 1], digits[i]);
    }
  }

  /** Incremental update with a single new tick */
  update(prevDigit, newDigit) {
    this.counts[prevDigit][newDigit]++;
    this.rowTotals[prevDigit]++;
    this.total++;
  }

  /** Returns probability distribution for next digit given `lastDigit` */
  nextProbs(lastDigit) {
    const total = this.rowTotals[lastDigit];
    if (total === 0) return Array(10).fill(0.1); // uniform fallback
    return this.counts[lastDigit].map(c => c / total);
  }

  /** Full 10×10 matrix as percentages (for dashboard display) */
  getMatrix() {
    return this.counts.map((row, i) => {
      const total = this.rowTotals[i] || 1;
      return row.map(c => parseFloat(((c / total) * 100).toFixed(1)));
    });
  }

  /**
   * Generate trade signal based on most recent digit's transition probabilities.
   * @param {number} lastDigit
   * @returns {Signal|null}
   */
  getSignal(lastDigit) {
    if (this.total < MC.minTicks) return null;
    if (this.rowTotals[lastDigit] < 20) return null;   // need sufficient samples

    const probs = this.nextProbs(lastDigit);
    let maxP = 0, maxD = 0, minP = 1, minD = 0;
    for (let d = 0; d <= 9; d++) {
      if (probs[d] > maxP) { maxP = probs[d]; maxD = d; }
      if (probs[d] < minP) { minP = probs[d]; minD = d; }
    }

    // MATCH on most-likely transition if strongly biased
    if (maxP >= MC.hotTransition) {
      return {
        strategy: 'markov', contractType: 'DIGITMATCH', barrier: maxD,
        confidence: Math.min(0.80, 0.55 + (maxP - MC.hotTransition) * 3),
        winProb: maxP,
        label: `Markov Match ${maxD}`,
        reasoning: `After digit ${lastDigit}: digit ${maxD} has P=${(maxP*100).toFixed(1)}% (${this.counts[lastDigit][maxD]}/${this.rowTotals[lastDigit]} samples).`,
      };
    }

    // DIFFERS on least-likely transition if strongly suppressed
    if (minP <= MC.coldTransition && this.rowTotals[lastDigit] >= 50) {
      const winProb = 1 - minP;
      return {
        strategy: 'markov', contractType: 'DIGITDIFF', barrier: minD,
        confidence: Math.min(0.82, 0.60 + (MC.coldTransition - minP) * 5),
        winProb,
        label: `Markov Diff ${minD}`,
        reasoning: `After digit ${lastDigit}: digit ${minD} has P=${(minP*100).toFixed(1)}% — rarely follows. DIFFERS win ≈${(winProb*100).toFixed(0)}%.`,
      };
    }

    return null;
  }

  get sampleSize() { return this.total; }
}

// One instance per symbol — exported as a factory
const instances = {};
function getInstance(symbol) {
  if (!instances[symbol]) instances[symbol] = new MarkovChain();
  return instances[symbol];
}

module.exports = { getInstance };
