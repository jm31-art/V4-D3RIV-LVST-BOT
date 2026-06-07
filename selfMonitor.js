// selfMonitor.js — Autonomous Health Monitor
// Runs continuously alongside the bot. Detects market conditions,
// triggers circuit breakers, and adapts strategy thresholds — all
// without any human interaction.
'use strict';

const cfg    = require('./config');
const { monitor: M } = cfg;
const EventEmitter = require('events');

class SelfMonitor extends EventEmitter {
  constructor() {
    super();
    // Per-symbol rolling trade history
    this._history  = {};   // sym → [{ isWin, profit, ts }]
    // Circuit breaker state
    this._cb       = {};   // sym → { active: bool, until: timestamp, consLoss: number }
    // Regime per symbol
    this._regime   = {};   // sym → 'uniform' | 'mild_bias' | 'strong_bias'
    // Adapted thresholds (can drift from config defaults)
    this._thresh   = {
      coldThreshold: cfg.dfa.coldThreshold,
      hotThreshold:  cfg.dfa.hotThreshold,
      minConfidence: cfg.minConfidence,
    };
  }

  // ── Called after every settled trade ──────────────────────────────────

  onTrade(sym, isWin, profit) {
    if (!this._history[sym])  this._history[sym] = [];
    if (!this._cb[sym])       this._cb[sym]       = { active: false, until: 0, consLoss: 0 };

    const hist = this._history[sym];
    hist.push({ isWin, profit, ts: Date.now() });
    if (hist.length > 100) hist.shift();     // keep last 100

    const cb = this._cb[sym];
    if (!isWin) { cb.consLoss++; } else { cb.consLoss = 0; }

    // ── Circuit breaker ────────────────────────────────────────────────
    if (cb.consLoss >= M.circuitBreakerLosses && !cb.active) {
      cb.active = true;
      cb.until  = Date.now() + M.circuitBreakerPauseMs;
      this.emit('circuitBreaker', {
        sym, reason: `${cb.consLoss} consecutive losses`,
        resumeAt: new Date(cb.until).toISOString(),
        pauseMs: M.circuitBreakerPauseMs,
      });
    }
    if (cb.active && Date.now() > cb.until) {
      cb.active   = false;
      cb.consLoss = 0;
      this.emit('circuitReset', { sym });
    }

    // ── Adaptive thresholds ─────────────────────────────────────────────
    this._adaptThresholds(sym);
  }

  // ── Called on every tick with latest freq map ─────────────────────────

  onFreq(sym, freqMap) {
    const vals = Object.values(freqMap);
    const max  = Math.max(...vals);
    const min  = Math.min(...vals);

    let regime;
    if (max < M.regimeUniformMax)     regime = 'uniform';
    else if (max >= M.regimeHotMin)   regime = 'strong_bias';
    else                              regime = 'mild_bias';

    const prev = this._regime[sym];
    this._regime[sym] = regime;
    if (prev !== regime) this.emit('regimeChange', { sym, regime, max, min });
  }

  // ── Public API ─────────────────────────────────────────────────────────

  canTrade(sym) {
    const cb  = this._cb[sym];
    if (!cb) return { ok: true };
    if (cb.active) {
      if (Date.now() > cb.until) { cb.active = false; cb.consLoss = 0; return { ok: true }; }
      return { ok: false, reason: `Circuit breaker active until ${new Date(cb.until).toLocaleTimeString()}` };
    }
    if (this._regime[sym] === 'uniform') {
      return { ok: false, reason: 'Market too uniform — no edge' };
    }
    return { ok: true };
  }

  recentWinRate(sym, n = M.rollingWindow) {
    const h = this._history[sym] || [];
    if (h.length === 0) return null;
    const slice = h.slice(-n);
    return slice.filter(t => t.isWin).length / slice.length;
  }

  regime(sym) { return this._regime[sym] || 'unknown'; }

  thresholds() { return { ...this._thresh }; }

  getStats() {
    const out = {};
    for (const sym of cfg.symbols) {
      const cb  = this._cb[sym]  || {};
      const hist= this._history[sym] || [];
      out[sym]  = {
        regime:         this._regime[sym]  || 'unknown',
        circuitBreaker: cb.active         || false,
        cbUntil:        cb.active ? new Date(cb.until).toISOString() : null,
        consLoss:       cb.consLoss        || 0,
        recentWinRate:  this.recentWinRate(sym),
        totalTrades:    hist.length,
      };
    }
    return { symbols: out, thresholds: this._thresh };
  }

  // ── Internal ───────────────────────────────────────────────────────────

  _adaptThresholds(sym) {
    const wr = this.recentWinRate(sym, M.rollingWindow);
    if (wr === null) return;

    // If recent win rate is low, tighten the cold threshold (require colder digits)
    if (wr < M.minWinRateToTrade) {
      this._thresh.coldThreshold = Math.max(5.0, this._thresh.coldThreshold - 0.3);
      this._thresh.hotThreshold  = Math.min(18.0, this._thresh.hotThreshold + 0.3);
      this._thresh.minConfidence = Math.min(0.85, this._thresh.minConfidence + 0.02);
      this.emit('thresholdAdapt', { reason: `Win rate ${(wr*100).toFixed(0)}% below target`, ...this._thresh });
    }
    // If win rate is excellent, slightly relax thresholds to find more trades
    else if (wr > 0.82) {
      this._thresh.coldThreshold = Math.min(cfg.dfa.coldThreshold, this._thresh.coldThreshold + 0.1);
      this._thresh.hotThreshold  = Math.max(cfg.dfa.hotThreshold,  this._thresh.hotThreshold  - 0.1);
      this._thresh.minConfidence = Math.max(cfg.minConfidence,      this._thresh.minConfidence - 0.01);
    }
  }
}

module.exports = new SelfMonitor();
