// streakAnalysis.js — Streak Detection & Pattern-Break Strategy Engine
// Tracks consecutive runs of even/odd, high/low, and same-digit.
// Community insight: after 4+ same-class ticks, probability of a break increases.
'use strict';

const cfg = require('./config');
const THRESH = cfg.streak.breakThreshold;   // default 4

/**
 * Analyse the tail of a digit stream for streak-based trade opportunities.
 *
 * @param {number[]} digits  — full digit history, oldest → newest
 * @returns {{ streaks, signals, distribution }}
 */
function analyse(digits) {
  if (!digits || digits.length < cfg.streak.minHistory) {
    return { streaks: {}, signals: [], distribution: { low: 50, high: 50 } };
  }

  const streaks      = _computeStreaks(digits);
  const distribution = _distribution(digits);
  const signals      = [];

  // ── Even/Odd streak break ───────────────────────────────────────────────
  if (cfg.strategies.streakBreak.enabled) {
    if (streaks.evenOdd.length >= THRESH) {
      const isEvenStreak = streaks.evenOdd.type === 'even';
      const conf = Math.min(0.80, 0.60 + (streaks.evenOdd.length - THRESH) * 0.04);
      signals.push({
        strategy:     'streakBreak',
        contractType: isEvenStreak ? 'DIGITODD' : 'DIGITEVEN',
        barrier:      null,
        confidence:   conf,
        winProb:      0.55,
        label:        isEvenStreak ? 'Streak Break → Odd' : 'Streak Break → Even',
        reasoning:    `${streaks.evenOdd.length} consecutive ${streaks.evenOdd.type.toUpperCase()} digits. Pattern break expected.`,
      });
    }

    // ── High/Low streak break ─────────────────────────────────────────────
    if (streaks.highLow.length >= THRESH) {
      const isHighStreak = streaks.highLow.type === 'high';
      const conf = Math.min(0.78, 0.60 + (streaks.highLow.length - THRESH) * 0.04);
      if (isHighStreak) {
        // After N high digits (5-9), expect low → UNDER 5
        signals.push({
          strategy: 'streakBreak', contractType: 'DIGITUNDER', barrier: 5,
          confidence: conf, winProb: 0.50,
          label: 'Streak Break → Under 5',
          reasoning: `${streaks.highLow.length} consecutive HIGH digits (5-9). Low digit expected next.`,
        });
      } else {
        // After N low digits (0-4), expect high → OVER 4
        signals.push({
          strategy: 'streakBreak', contractType: 'DIGITOVER', barrier: 4,
          confidence: conf, winProb: 0.50,
          label: 'Streak Break → Over 4',
          reasoning: `${streaks.highLow.length} consecutive LOW digits (0-4). High digit expected next.`,
        });
      }
    }

    // ── Distribution imbalance ─────────────────────────────────────────────
    // When low (0-4) vs high (5-9) is heavily skewed, market should mean-revert
    if (distribution.low > 62) {
      signals.push({
        strategy: 'streakBreak', contractType: 'DIGITOVER', barrier: 4,
        confidence: 0.66, winProb: 0.55,
        label: 'Distribution → Over 4',
        reasoning: `Low digits (0-4) at ${distribution.low.toFixed(0)}% — imbalance. High digits likely next.`,
      });
    } else if (distribution.high > 62) {
      signals.push({
        strategy: 'streakBreak', contractType: 'DIGITUNDER', barrier: 5,
        confidence: 0.66, winProb: 0.55,
        label: 'Distribution → Under 5',
        reasoning: `High digits (5-9) at ${distribution.high.toFixed(0)}% — imbalance. Low digits likely next.`,
      });
    }
  }

  return { streaks, signals, distribution };
}

/**
 * Compute current streak lengths for even/odd and high/low classes
 * working backwards from the most recent digit.
 */
function _computeStreaks(digits) {
  const last = digits[digits.length - 1];

  // Even/Odd streak
  let eoLen  = 0;
  const eoClass = last % 2 === 0 ? 'even' : 'odd';
  for (let i = digits.length - 1; i >= 0; i--) {
    const cls = digits[i] % 2 === 0 ? 'even' : 'odd';
    if (cls === eoClass) eoLen++;
    else break;
  }

  // High/Low streak (high = 5-9, low = 0-4)
  let hlLen  = 0;
  const hlClass = last >= 5 ? 'high' : 'low';
  for (let i = digits.length - 1; i >= 0; i--) {
    const cls = digits[i] >= 5 ? 'high' : 'low';
    if (cls === hlClass) hlLen++;
    else break;
  }

  // Same-digit streak
  let sdLen = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    if (digits[i] === last) sdLen++;
    else break;
  }

  return {
    evenOdd: { type: eoClass, length: eoLen },
    highLow: { type: hlClass, length: hlLen },
    sameDig: { digit: last,   length: sdLen },
  };
}

/**
 * Returns { low: %, high: % } distribution of last 100 digits
 */
function _distribution(digits) {
  const sl = digits.slice(-100);
  let low = 0, high = 0;
  for (const d of sl) d <= 4 ? low++ : high++;
  const total = sl.length || 1;
  return { low: (low / total) * 100, high: (high / total) * 100 };
}

module.exports = { analyse };
