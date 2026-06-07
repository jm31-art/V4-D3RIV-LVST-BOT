// kelly.js — Kelly Criterion + Expected Value Calculator
// Only returns a positive stake when the trade has positive expected value.
// Uses quarter-Kelly for safety (proven to be near-optimal in practice).
'use strict';

const cfg = require('./config');
const { payouts, risk: R } = cfg;

/**
 * Kelly formula:  f = (p*b - q) / b
 *   p = win probability,  q = 1 - p
 *   b = net profit per $1 staked
 *
 * If f <= 0 the trade has negative expected value -> return 0 (skip trade).
 * We use quarter-Kelly (f / 4) to reduce variance.
 *
 * @param {string}      contractType
 * @param {number|null} barrier
 * @param {number}      winProb  - estimated win probability [0,1]
 * @param {number}      balance  - current account balance
 * @returns {{ stake:number, kelly:number, ev:number, shouldTrade:boolean }}
 */
function calculate(contractType, barrier, winProb, balance) {
  const b = _payout(contractType, barrier);
  if (!b || b <= 0) return _noTrade();

  const p = Math.min(0.99, Math.max(0.01, winProb));
  const q = 1 - p;

  const ev     = p * b - q;                   // expected profit per $1 stake
  const full   = (p * b - q) / b;             // full Kelly fraction
  const frac   = full * R.kellyFraction;       // quarter-Kelly

  if (ev <= cfg.minEV || frac <= 0) return _noTrade();

  const maxStake = Math.min(
    balance * frac,
    balance * 0.02,                            // hard 2% per-trade cap
    R.baseStake * R.maxMultiplier
  );
  const stake = parseFloat(Math.max(R.baseStake * 0.5, maxStake).toFixed(2));

  return { stake, kelly: parseFloat(frac.toFixed(4)), ev: parseFloat(ev.toFixed(5)), shouldTrade: true };
}

/**
 * Quick EV check (no stake sizing) — used for signal ranking.
 * Returns expected profit per $1 staked.
 */
function ev(contractType, barrier, winProb) {
  const b = _payout(contractType, barrier);
  if (!b) return -1;
  return winProb * b - (1 - winProb);
}

function _payout(contractType, barrier) {
  const key = (barrier !== null && barrier !== undefined)
    ? `${contractType}_${barrier}`
    : contractType;
  return payouts[key] ?? payouts[contractType] ?? null;
}

function _noTrade() {
  return { stake: 0, kelly: 0, ev: 0, shouldTrade: false };
}

module.exports = { calculate, ev };
