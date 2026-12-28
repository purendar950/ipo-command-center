# IPO Command Center

A unified Indian IPO dashboard & live data pipeline combining the strongest capabilities of four open-source IPO trackers into a single web command center:

1. **[JigarRughani/ipo-app](https://github.com/JigarRughani/ipo-app)** — NSE IPO feeds, InvestorGain GMP, company logos, official registrar allotment links, SEBI T+3 timeline, and live IPO RSS news (Mint, Business Standard, Economic Times).
2. **[vikas9dev/ipo-tracker](https://github.com/vikas9dev/ipo-tracker)** — Dual-source GMP cross-checking (InvestorGain + IPOWatch), Chittorgarh broker views/OHLC, and transparent point-by-point rule-based **Listing Score** & **Long-Term Score**.
3. **[palashkuchroo/ipo-radar](https://github.com/palashkuchroo/ipo-radar)** — Category-wise **Allotment Odds** calculator (Retail / HNI / QIB), **Profit per Lot**, Chart.js visual comparisons, 3-year financials, and 63 **AI RHP Health Checks**.
4. **[hedaprateek/ipo-tracker](https://github.com/hedaprateek/ipo-tracker)** — Multi-source resilient failover, **After-Listing & GMP Accuracy Audit**, **NIFTY 50 Market Breadth**, **Side-by-Side Comparison**, **My Applications / PAN Profiles**, and `.ics` calendar export.

## Quick Start

```bash
pnpm test          # run unit & API server tests
pnpm run sync-sources  # merge local data from ~/ipo-sources/* (if installed)
pnpm run fetch     # pull live InvestorGain, IPOWatch, NSE, Yahoo Finance & RSS news
pnpm run notify -- --dry-run  # preview Telegram Apply / Apply·lottery alerts
pnpm run build     # build static GitHub Pages bundle into site/
pnpm start         # start local server at http://127.0.0.1:3880
```

### Telegram Apply Alerts
Add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` to **GitHub Actions → Secrets** (or local environment). Every scheduled refresh notifies once whenever an open IPO has a Call of **Apply** or **Apply · lottery**.

## Disclaimer

GMP (grey-market premium) is unofficial data and rule-based scores are deterministic heuristics, not investment advice. Always read the RHP/DRHP before applying.
