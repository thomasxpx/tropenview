# Tropenview

Self-hosted charts for crypto and traditional markets. Compare symbols, draw levels, add indicators and replay historical bars. The browser renders charts; a local Node service handles account sync, market data and alerts.

## Run locally

Use Node.js 24 and npm on Linux or macOS.

```sh
git clone https://github.com/thomasxpx/tropenview.git
cd tropenview
npm ci --ignore-scripts
npm ci --prefix tools/lint --ignore-scripts
mkdir -p "$HOME/.local/share/openview"
OPENVIEW_ALERTS_ENV_FILE="$HOME/.local/share/openview/.env" OPENVIEW_ALERTS_HOST=127.0.0.1 npm run alerts
```

Leave the service running on port `3010`. In a second terminal, from the same directory:

```sh
npm run dev -- --host 127.0.0.1 --port 3000 --strictPort
```

Open [127.0.0.1:3000](http://127.0.0.1:3000). Choose **Create a new code** and save it privately. Use the same code to restore your workspace on another browser connected to this server.

## Use and maintain

- Click the symbol to choose a market and exchange. Pick an interval, then use **Indicators** or **Bar Replay**. Drawings follow the symbol across intervals.
- Back up `~/.local/share/openview/`, including the generated `.env` sync key. Keep it private. Telegram is optional; see [service configuration](server/alerts/main.ts).
- `npm test` runs the tests. `npm run build` checks and builds the frontend into `dist/`. Keep the Node service running when serving the build on port `3000`.

Based on [OpenView](https://github.com/hpiotrowski/openview) · [MIT license](LICENSE). Internal names and settings still use `openview`.
