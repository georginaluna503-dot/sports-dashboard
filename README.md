# Quant Sports Analytics Dashboard

A client-side sports analytics and paper-trading dashboard. It reads public ESPN endpoints directly
from the browser, estimates win probabilities and edges with sport-specific models, and tracks a
local bet ledger. There is no backend. It is not betting advice.

## Run it

```bash
python3 -m http.server 8000   # any static server works
# open http://localhost:8000/index.html
```

## Test it

```bash
npm install
npm test                 # unit and DOM regression tests (node --test)
npx playwright install chromium
npm run test:e2e         # browser end-to-end tests
npm run test:a11y        # axe-core accessibility and touch-target checks
npm run report:generate  # regenerate the committed calibration report from the ESPN seed
npm run report:check     # CI calibration-regression check
```

## Refresh the bundled ESPN archive seed

```bash
npm run seed:espn        # or: node scripts/fetch-espn-archive-seed.js --days=7
```

## Where things are

- `engine-*.js`, `sim-*.js`, `quant-engine.js`: models, simulators and the ensemble.
- `betting-math.js`, `kelly-optimizer.js`: de-vig, expected value, uncertainty-shrunk Kelly and bankroll Monte Carlo.
- `stats-utils.js`: shared statistical helpers (intervals, power gates, proper scores, RPS).
- `calibration.js`, `backtest-report.js`, `backtest-harness.js`, `research-audit.js`, `forward-test.js`: validation, separate backtests, soccer RPS, reliability curves and hash-chained forward tests.
- `data-feeds.js`, `odds-archive.js`: ESPN feeds, expected-goals / play-by-play extraction and the local odds archive (IndexedDB).
- `app-*.js`, `index.html`: the UI.
- `reports/calibration-report.json`: committed reproducible calibration results shown in the Lab tab.
- `scripts/generate-calibration-report.js`, `scripts/check-calibration-report.js`: report generation and CI regression check.

## Read this before trusting an edge

With public ESPN data only, the dashboard cannot prove sharp-book closing-line value. The model
defaults to a 25% weight against the market price and a positive 2% minimum-edge filter. Separate
backtests report model-only and market-informed Brier / log loss with paired intervals, and Brier
and CLV are the headline evidence instead of noisy ROI. See [MODEL_CARD.md](MODEL_CARD.md) for
methods and limits.

## License

Not yet chosen. Add a LICENSE file before sharing the code.
