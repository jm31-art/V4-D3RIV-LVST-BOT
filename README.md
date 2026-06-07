# D3RIV-DIG1T v4 — ML Edition

Fully autonomous Deriv Last Digit trading bot with three machine-learning layers,
EV gating, Kelly Criterion sizing, and a real-time analysis dashboard.
Deploys to **Render** in one click — no server maintenance required.

---

## What makes it autonomous

| Layer | File | What it does |
|---|---|---|
| **Signal Engine** | `signalEngine.js` | Aggregates DFA + Streak + Markov, scores every signal by Expected Value |
| **EV Gating** | `kelly.js` | Rejects any trade with negative expected value — zero-commission filter |
| **Kelly Sizing** | `kelly.js` | Quarter-Kelly stake per trade — mathematically optimal growth |
| **Thompson Sampling** | `ml.js` | Beta-distribution bandit learns which strategy wins per symbol |
| **Logistic Regression** | `ml.js` | Online SGD model learns P(win) from 8 market features |
| **Q-Learning** | `ml.js` | Tabular Q-table learns best strategy per market regime |
| **Circuit Breaker** | `selfMonitor.js` | Auto-pauses after 3 consecutive losses, auto-resumes after 3 min |
| **Regime Detection** | `selfMonitor.js` | Skips trading when market is uniform (no edge) |
| **Adaptive Thresholds** | `selfMonitor.js` | Tightens cold/hot thresholds when win rate drops below 60% |
| **Daily Safety Rails** | `riskManager.js` | Loss limit 8%, session profit target 6%, max 200 trades/day |

---

## Strategies (all 3 engines run every tick, best EV+ signal wins)

### Dollar Printer DFA (digitAnalysis.js)
| Strategy | Entry condition | Contract |
|---|---|---|
| **Differs** | Coldest digit ≤ 8.0% → P(win) ≈ 92% | DIGITDIFF |
| **Even** | Digit 4 ≥ 13% in ≥2 windows | DIGITEVEN |
| **Odd** | Digit 5 ≥ 13% in ≥2 windows | DIGITODD |
| **Over 3** | Any even digit (0,2,4,6,8) ≥ 13% | DIGITOVER barrier=3 |
| **Under 7** | Any odd digit (1,3,5,7) ≥ 13% | DIGITUNDER barrier=7 |
| **Over 2** | Digits 0, 1, 2 all ≤ 9% | DIGITOVER barrier=2 |
| **Matches** | Hottest digit ≥ 15% in all 3 windows | DIGITMATCH |

### Streak Break (streakAnalysis.js)
- After 4+ consecutive even → bet ODD; after 4+ consecutive odd → bet EVEN
- After 4+ consecutive high (5–9) → UNDER 5; after 4+ low (0–4) → OVER 4
- Distribution imbalance ≥ 62% → mean reversion trade

### Markov Chain (markovChain.js)
- Builds a 10×10 online transition probability matrix
- MATCHES when P(digit_j | digit_i) ≥ 18%
- DIFFERS when P(digit_j | digit_i) ≤ 5% (with ≥50 samples for that row)

---

## EV Gating — why this is the key improvement

Every signal passes through a Kelly EV filter before a trade is placed:

```
EV = p × payout - (1-p)
Kelly fraction = (p × payout - (1-p)) / payout
```

If EV ≤ 0.005 per dollar, the trade is skipped. This means:
- DIFFERS only fires when digit is ≤ 8% (not just ≤ 9.5%)
- EVEN/ODD only fires when ML-adjusted win probability > 50.5%
- On random data: ~70% of potential trades are rejected (no edge)
- On biased Deriv data: the remaining 30% are high-conviction, profitable trades

---

## Dashboard panels

- **Digit Frequency Bars** — 10 bars, green = hot ≥13%, red = cold ≤8%
- **Digit Heatmap** — color intensity grid
- **Hot/Cold Bubbles** — canvas bubble chart, size = frequency
- **Pyramid Trend Chart** — dominant digit per window (25t / 50t / 100t)
- **Streak Tracker** — consecutive run lengths with break alerts
- **Distribution Chart** — Low vs High vs Even vs Odd live percentages
- **Markov Matrix** — 10×10 transition table, green = hot path
- **AI Signals Panel** — every signal with EV, Kelly %, win probability
- **ML Learning Panel** — Thompson Sampling arm win rates + LR weights chart
- **Session Equity Curve** — live P&L chart
- **Trade History** — every trade with EV, adjusted win%, profit, strategy

---

## Deploy to Render (3 steps)

```bash
# 1. Push to GitHub
git init && git add . && git commit -m "D3RIV-DIG1T v4"
gh repo create deriv-digit-bot --public --push

# 2. Render.com → New Web Service → connect repo
#    render.yaml is auto-detected

# 3. Render dashboard → Environment → add secrets:
#    DEMO_API_TOKEN = your token (app.deriv.com/account/api-token)
#    LIVE_API_TOKEN = your live token (optional)
```

Dashboard live at `https://your-service.onrender.com`

To start trading: open the dashboard, click **▶ Start Trading**.

To auto-trade on deploy: set `AUTO_START_TRADING=true` in Render env vars.

---

## Run locally

```bash
git clone <your-repo> && cd deriv-digit-bot
npm install
cp .env.example .env    # add DEMO_API_TOKEN
npm start               # open http://localhost:3000
npm run backtest        # run strategy backtests
```

---

## File map

```
server.js          → Express + Socket.io (Render entry point)
derivBot.js        → WebSocket engine + full trade lifecycle
signalEngine.js    → Master signal aggregation + EV gating
digitAnalysis.js   → Dollar Printer DFA (7 strategy variants)
streakAnalysis.js  → Streak break + distribution imbalance
markovChain.js     → Online Markov transition matrix
ml.js              → Thompson Sampling + Logistic Regression + Q-Learning
kelly.js           → Kelly Criterion EV calculator
selfMonitor.js     → Circuit breaker + regime detection + threshold adaptation
riskManager.js     → Kelly/Oscar's Grind/D'Alembert/Martingale
contracts.js       → All 6 digit contract builders with validation
db.js              → In-memory store (Render-safe, no native deps)
backtest.js        → Walk-forward ML backtest (node backtest.js)
config.js          → All parameters in one place
render.yaml        → One-click Render deployment
public/index.html  → Full dark-mode ML dashboard (625 lines)
```

---

## ⚠ Risk Warning
Always test thoroughly on demo before going live.
