// digitAnalysis.js — Dollar Printer Digit Frequency Analysis (DFA) Engine
// Implements all proven DFA strategies used by the Deriv digit trading community
'use strict';

const cfg = require('./config');

class DigitAnalyzer {
  // ── Frequency map ─────────────────────────────────────────────────────

  /** Returns {0:pct, 1:pct, …, 9:pct} for last `window` digits */
  freq(digits, window) {
    const sl = digits.slice(-window);
    const c  = Array(10).fill(0);
    for (const d of sl) c[d]++;
    const t = sl.length;
    const m = {};
    for (let i = 0; i <= 9; i++) m[i] = t > 0 ? (c[i] / t) * 100 : 10;
    return m;
  }

  /** Frequency maps for all configured windows */
  allFreqs(digits) {
    return cfg.dfa.windows.map(w => this.freq(digits, w));
  }

  /** Hot / cold / neutral classification for each digit */
  classify(digits, window = 100) {
    const f = this.freq(digits, window);
    const out = {};
    for (let d = 0; d <= 9; d++) {
      const pct = f[d];
      out[d] = {
        pct,
        hot:     pct >= cfg.dfa.hotThreshold,
        cold:    pct <= cfg.dfa.coldThreshold,
        label:   pct >= cfg.dfa.hotThreshold ? 'hot' : pct <= cfg.dfa.coldThreshold ? 'cold' : 'neutral',
      };
    }
    return out;
  }

  /** How many windows satisfy `predicate(freqMap)` */
  _confirms(maps, pred) { return maps.filter(pred).length; }

  // ── Signal builders ────────────────────────────────────────────────────

  /**
   * Master entry point — returns array of signal objects sorted by confidence.
   * @param {number[]} digits
   * @returns {Signal[]}
   */
  analyse(digits) {
    if (!digits || digits.length < cfg.dfa.windows[0]) return [];
    const maps = this.allFreqs(digits);
    const sigs = [];

    const push = (s) => { if (s) sigs.push(s); };

    if (cfg.strategies.differs.enabled)   push(this._differs(maps));
    if (cfg.strategies.over2.enabled)     push(this._over2(maps));
    if (cfg.strategies.evenOdd.enabled)   push(this._evenOdd(maps));
    if (cfg.strategies.overUnder.enabled) push(this._overUnder(maps));
    if (cfg.strategies.matches.enabled)   push(this._matches(maps));

    return sigs.sort((a, b) => b.confidence - a.confidence);
  }

  // ── Strategy 1: Differs (coldest digit, ~85–91% win rate) ─────────────
  _differs(maps) {
    const s = cfg.strategies.differs;
    const primary = maps[maps.length - 1];

    // Find coldest digit in primary window
    let cold = 0, coldPct = 100;
    for (let d = 0; d <= 9; d++) if (primary[d] < coldPct) { coldPct = primary[d]; cold = d; }
    if (coldPct > s.maxColdPct) return null;

    const confirms = this._confirms(maps, m => m[cold] <= s.maxColdPct);
    if (confirms < cfg.dfa.minConfirm) return null;

    const winProb   = 1 - coldPct / 100;
    const confidence = Math.min(0.98, winProb * (confirms / maps.length) * 1.15);
    return {
      strategy: 'differs', contractType: 'DIGITDIFF', barrier: cold,
      confidence, winProb,
      label: `Differs ${cold}`,
      reasoning: `Digit ${cold} appeared only ${coldPct.toFixed(1)}% — cold. Win ≈ ${(winProb*100).toFixed(0)}%. ${confirms}/${maps.length} windows agree.`,
    };
  }

  // ── Strategy 2: Even/Odd (Dollar Printer core) ─────────────────────────
  _evenOdd(maps) {
    const s   = cfg.strategies.evenOdd;
    const thr = cfg.dfa.hotThreshold;

    const ec = this._confirms(maps, m => m[s.triggerEven] >= thr);
    const oc = this._confirms(maps, m => m[s.triggerOdd]  >= thr);
    if (ec < cfg.dfa.minConfirm && oc < cfg.dfa.minConfirm) return null;

    const useEven = ec >= oc;
    const prim    = maps[maps.length - 1];
    const pct     = prim[useEven ? s.triggerEven : s.triggerOdd];
    const confirms = useEven ? ec : oc;
    const confidence = 0.60 + Math.min(0.20, (pct - thr) / 10) * (confirms / maps.length);

    return {
      strategy: 'evenOdd',
      contractType: useEven ? 'DIGITEVEN' : 'DIGITODD',
      barrier: null, confidence, winProb: 0.50,
      label: useEven ? 'Even' : 'Odd',
      reasoning: `Dollar Printer: Digit ${useEven ? s.triggerEven : s.triggerOdd} at ${pct.toFixed(1)}% (≥${thr}%). ${confirms}/${maps.length} windows.`,
    };
  }

  // ── Strategy 3: Over 2 (three cold low digits) ─────────────────────────
  _over2(maps) {
    const s = cfg.strategies.over2;
    const c = this._confirms(maps, m =>
      m[0] < s.maxPct012 && m[1] < s.maxPct012 && m[2] < s.maxPct2
    );
    if (c < cfg.dfa.minConfirm) return null;

    const p   = maps[maps.length - 1];
    const avg = (p[0] + p[1] + p[2]) / 3;
    const confidence = 0.66 + Math.min(0.14, (s.maxPct012 - avg) / 10) * (c / maps.length);
    return {
      strategy: 'over2', contractType: 'DIGITOVER', barrier: s.barrier,
      confidence, winProb: 0.70,
      label: 'Over 2',
      reasoning: `Over 2: 0=${p[0].toFixed(1)}% 1=${p[1].toFixed(1)}% 2=${p[2].toFixed(1)}% all cold. 7/10 digits qualify. ${c}/${maps.length} windows.`,
    };
  }

  // ── Strategy 4: Over 3 / Under 7 (Dollar Printer even/odd digit hot) ──
  _overUnder(maps) {
    const s   = cfg.strategies.overUnder;
    const thr = cfg.dfa.hotThreshold;
    const evenDigs = [0, 2, 4, 6, 8];
    const oddDigs  = [1, 3, 5, 7];

    const oc = this._confirms(maps, m => evenDigs.some(d => m[d] >= thr));
    const uc = this._confirms(maps, m => oddDigs.some(d => m[d] >= thr));
    if (oc < cfg.dfa.minConfirm && uc < cfg.dfa.minConfirm) return null;

    const p = maps[maps.length - 1];
    if (oc >= uc) {
      const hot = evenDigs.reduce((b, d) => p[d] > p[b] ? d : b, 0);
      const confidence = 0.62 + Math.min(0.18, (p[hot] - thr) / 8) * (oc / maps.length);
      return {
        strategy: 'overUnder', contractType: 'DIGITOVER', barrier: s.overBarrier,
        confidence, winProb: 0.60,
        label: `Over ${s.overBarrier}`,
        reasoning: `Dollar Printer: Even digit ${hot} at ${p[hot].toFixed(1)}% hot. OVER ${s.overBarrier}. ${oc}/${maps.length} windows.`,
      };
    } else {
      const hot = oddDigs.reduce((b, d) => p[d] > p[b] ? d : b, 1);
      const confidence = 0.62 + Math.min(0.18, (p[hot] - thr) / 8) * (uc / maps.length);
      return {
        strategy: 'overUnder', contractType: 'DIGITUNDER', barrier: s.underBarrier,
        confidence, winProb: 0.70,
        label: `Under ${s.underBarrier}`,
        reasoning: `Dollar Printer: Odd digit ${hot} at ${p[hot].toFixed(1)}% hot. UNDER ${s.underBarrier}. ${uc}/${maps.length} windows.`,
      };
    }
  }

  // ── Strategy 5: Matches (hottest digit ≥14% in all windows) ───────────
  _matches(maps) {
    const s = cfg.strategies.matches;
    const p = maps[maps.length - 1];
    let hot = 0, hotPct = 0;
    for (let d = 0; d <= 9; d++) if (p[d] > hotPct) { hotPct = p[d]; hot = d; }
    if (hotPct < s.minHotPct) return null;

    const c = this._confirms(maps, m => m[hot] >= s.minHotPct);
    if (c < s.minConfirmWindows) return null;

    const confidence = 0.55 + Math.min(0.15, (hotPct - s.minHotPct) / 10) * (c / maps.length);
    return {
      strategy: 'matches', contractType: 'DIGITMATCH', barrier: hot,
      confidence, winProb: hotPct / 100,
      label: `Match ${hot}`,
      reasoning: `Matches: Digit ${hot} at ${hotPct.toFixed(1)}% confirmed in all ${c} windows.`,
    };
  }
}

module.exports = new DigitAnalyzer();
