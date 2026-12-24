# Browser verification

## Environment

- Windows, Chrome 159.0.8154.113 through Playwright Chromium.
- Built React client served by the Express application. The browser suite uses an isolated PostgreSQL test database, an isolated Redis namespace and an active simulator.
- Visual review used the running local demo at `http://127.0.0.1:3000`.

## Commands and observations

| Command or check | Observed |
| --- | --- |
| `npm run check` | TypeScript and ESLint passed. |
| `npm run build` | Vite generated the production client, service worker and hashed assets. JavaScript output was 341 kB, or 101 kB gzip. |
| `npm run test:e2e` | Six Chromium cases passed against the built application in one minute. |
| `node node_modules/@playwright/test/cli.js test --grep UI-3 --trace=off` | The strengthened reconnect test passed in 13.9 seconds. The recovered feed reached the independently sampled server head from the outage. |
| Mobile and desktop visual review | At 375 × 812 and 1440 × 900, the live score and interaction panels were readable. There was no horizontal overflow or uncaught page error in either checked view. Captured `artifacts/local/browser-mobile.png` and `artifacts/local/browser-desktop.png`. |
| UI-1 layout and keyboard | Checked live delivery updates, commentary, scorecard disclosure, tab movement, and no serious or critical axe violations. |
| UI-2 account and interactions | Checked Escape and focus return in the account dialog, fan signup and logout, prediction confirmation and history, chat submission, grounded Ask and unsupported-data refusal. |
| UI-3 reconnect | Closed the browser's WebSocket and held it closed across new committed deliveries. Reconnected with the last applied sequence and observed each missed delivery once. |
| BONUS-1 offline | Closed the loaded tab, reopened it offline and verified the public score and offline label. Checked that the shell cache excluded API requests and that offline predictions were disabled. Restored the connection. |

## Changes after the initial browser run

The original selector matched the delivery filter as well as deliveries, which made sequence checks read `NaN`. The suite now selects delivery articles and checks connection status inside the scoreboard. It also holds a browser WebSocket disconnected while the simulator commits new deliveries, then checks the resume cursor and the delivered IDs.

The browser store now applies late commentary through the same synchronous feed update used for deliveries. This keeps the feed reference consistent while frames arrive close together. Cached score freshness comes from the latest delivery timestamp. Opening older deliveries retains the expanded feed window when new deliveries arrive.

## Evidence still needed

Real wicket push delivery requires an opted-in browser with a reachable push service. Native speech input and readback need a supported device with access to its microphone and speech service. A manual screen-reader session and public browser smoke check remain unverified.
