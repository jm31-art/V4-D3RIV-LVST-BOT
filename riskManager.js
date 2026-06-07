// riskManager.js v4 — Kelly-primary, Oscar's Grind/D'Alembert/Martingale fallback
'use strict';
const { risk: R } = require('./config');

class RiskManager {
  constructor() {
    this.mode         = R.mode;
    this.baseStake    = R.baseStake;
    this.maxMult      = R.maxMultiplier;
    this.balance      = 1000;
    this.currentStake = R.baseStake;
    this.sessionPnL   = 0;
    this.dailyLoss    = 0;
    this.dailyTrades  = 0;
    this.consWins     = 0;
    this.consLoss     = 0;
    this._ogUnit      = R.baseStake;
    this._mgStep      = 0;
  }

  updateBalance(b) { this.balance = b; }

  onResult(isWin, profit) {
    this.sessionPnL  += profit;
    this.dailyTrades++;
    if (!isWin) { this.dailyLoss += Math.abs(profit); this.consLoss++; this.consWins = 0; }
    else        { this.consWins++;  this.consLoss = 0; }
    if (this.mode !== 'kelly') this._updateStake(isWin);
  }

  /**
   * Kelly mode: stake is passed in from signalEngine.
   * Other modes: compute stake internally.
   */
  nextStake(kellyStake = null) {
    if (this._halted()) return 0;
    if (this.mode === 'kelly' && kellyStake !== null) {
      return parseFloat(Math.min(kellyStake, this.balance * 0.02, this.baseStake * this.maxMult).toFixed(2));
    }
    return parseFloat(Math.min(this.currentStake, this.balance * 0.02, this.baseStake * this.maxMult).toFixed(2));
  }

  _halted() {
    return this.dailyLoss   >= this.balance * R.dailyLossLimitPct ||
           this.sessionPnL  >= this.balance * R.sessionProfitPct  ||
           this.dailyTrades >= R.maxTradesPerDay;
  }
  haltReason() {
    if (this.dailyLoss   >= this.balance * R.dailyLossLimitPct) return 'Daily loss limit';
    if (this.sessionPnL  >= this.balance * R.sessionProfitPct)  return 'Session profit target hit';
    if (this.dailyTrades >= R.maxTradesPerDay)                   return 'Max daily trades';
    return null;
  }

  resetDaily() {
    this.dailyLoss=0; this.dailyTrades=0; this.sessionPnL=0;
    this.currentStake=this.baseStake; this._mgStep=0; this._ogUnit=this.baseStake;
  }

  stats() {
    return {
      mode: this.mode, balance: this.balance,
      currentStake: this.currentStake,
      sessionPnL:   parseFloat(this.sessionPnL.toFixed(2)),
      dailyLoss:    parseFloat(this.dailyLoss.toFixed(2)),
      dailyLossLimit: parseFloat((this.balance * R.dailyLossLimitPct).toFixed(2)),
      sessionTarget:  parseFloat((this.balance * R.sessionProfitPct).toFixed(2)),
      dailyTrades: this.dailyTrades, consWins: this.consWins, consLoss: this.consLoss,
      halted: this._halted(), haltReason: this.haltReason(),
    };
  }

  _updateStake(isWin) {
    switch (this.mode) {
      case 'oscars_grind': this._og(isWin); break;
      case 'dalembert':    this._dal(isWin); break;
      case 'martingale':   this._mg(isWin); break;
    }
  }
  _og(isWin)  { if(isWin){ if(this.sessionPnL<0) this._ogUnit=parseFloat((this._ogUnit+this.baseStake).toFixed(2)); else this._ogUnit=this.baseStake; } this.currentStake=this._ogUnit; }
  _dal(isWin) { this.currentStake=isWin ? Math.max(this.baseStake,parseFloat((this.currentStake-this.baseStake).toFixed(2))) : parseFloat((this.currentStake+this.baseStake).toFixed(2)); }
  _mg(isWin)  { if(isWin){ this._mgStep=0; this.currentStake=this.baseStake; } else { this._mgStep=Math.min(this._mgStep+1,Math.log2(this.maxMult)); this.currentStake=parseFloat((this.baseStake*Math.pow(2,this._mgStep)).toFixed(2)); } }
}

module.exports = new RiskManager();
