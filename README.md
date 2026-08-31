# BTC Address Monitor

Live dashboard: **https://throwingogo-hub.github.io/btc-address-monitor/**

The GitHub Pages edition is a read-only dashboard refreshed by GitHub Actions every six hours. Discord report configuration remains available only in the self-hosted Docker edition so webhook URLs are never exposed to browsers or committed to Git.

A local web app that tracks the amount of native BTC held inside non-overlapping on-chain address balance bands and by coin-age holder cohort:

**Balance bands**

- <1 BTC
- 1–10 BTC
- 10–100 BTC
- 100+ BTC

**Holder cohorts** (by coin age)

- Super short-term: <1 month
- Short-term: 1–6 months
- Long-term: 6 months–7 years
- Super long-term: 7+ years

The server reads free, keyless daily JSON published by BGeometrics (address-balance cohorts and age-of-coin bands), aggregates them into the display cohorts locally, and shows previous-day, 7-day, and 30-day changes using the exact source dates.

The home page also includes a TradingView-style chart (Lightweight Charts) of BTC price with toggleable overlay series for each balance band and holder cohort, plus area/candle price styles.

The **Daily History** navbar page is an Excel-style calendar ledger with one row for every date in the archive range. Days without a published source snapshot remain blank, with no interpolation. Each daily delta is calculated only when both that date and the immediately preceding calendar day have verified data. Every six-hour source check merges newly published dates into `data/history.json`; Docker keeps this archive in the persistent `btc-monitor-data` volume across container rebuilds and restarts.

## Run with Docker

1. Install and start Docker Desktop.
2. Open a terminal in this folder.
3. Run `docker compose up --build -d`.
4. Open `http://127.0.0.1:4173`.

Useful commands:

- View logs: `docker compose logs -f`
- Check status: `docker compose ps`
- Stop the app: `docker compose down`
- Stop and delete its cached data: `docker compose down -v`

The container runs as a non-root user, exposes the app only on localhost, includes a health check, and stores its verified source cache in the `btc-monitor-data` Docker volume. Set `BTC_MONITOR_PORT` before starting Compose to use a different host port.

## Run without Docker

1. Install Node.js 18 or newer.
2. Open a terminal in this folder.
3. Run `npm start`.
4. Open `http://127.0.0.1:4173`.

No package installation or API key is required.

On Windows, you can also double-click `Start BTC Address Monitor.cmd`. Keep its terminal window open while using the dashboard. The running app checks the source every six hours, and the Refresh button forces an immediate check.

## Discord daily report

The app can post a daily summary to a Discord channel via a webhook. Open the **Display** panel (bottom-right), scroll to the **Discord daily report** section, paste your webhook URL, set a send time and IANA timezone (e.g. `Asia/Taipei`), and hit **Save**. Use **Send test** to verify the webhook immediately.

- The report mirrors the dashboard: total tracked BTC, the four balance bands with held BTC and previous-day/7-day/30-day changes, the four holder cohorts with the same deltas, and the latest snapshot date.
- Settings persist in the `btc-monitor-data` Docker volume (`data/config.json` when run without Docker). The webhook URL is never returned to the browser after saving.
- The scheduled time is evaluated in the configured timezone; reports fire once per day and reschedule automatically.

The same settings can be provided via environment variables, which take precedence over the saved file:

- `DISCORD_WEBHOOK_URL` — full webhook URL.
- `DISCORD_REPORT_ENABLED` — `true`/`1` to enable.
- `DISCORD_REPORT_TIME` — `HH:MM` in 24-hour time.
- `DISCORD_REPORT_TIMEZONE` — IANA timezone, e.g. `Asia/Taipei`.

With Docker Compose, add these under the `app` service's `environment:` block.

## Verify

Run `npm test` to check the parser and cohort calculations.

## Data caveat

The app measures BTC held by address balance band—not the number of addresses and not unique owners. Exchanges and custodians may combine many owners in one address, while one owner may control many addresses. The smallest band is <1 BTC (BGeometrics does not publish a 0.001–1 BTC bin). Source snapshots are not guaranteed to appear every calendar day, so the interface always labels the exact dates and elapsed intervals used.
