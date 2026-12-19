# Features

This document describes capabilities that exist in the current source tree at `669cd66` (2026-12-19). ApexTrade AI is a **paper-trading simulator**; every balance, position, and order is simulated. The `LIVE` label in the UI refers to the live backend gateway and real external market/AI data, not real-money execution.

## Feature summary

| Area | Status | Summary |
| --- | --- | --- |
| Account registration and login | Implemented | Email/password accounts backed by PostgreSQL, BCrypt hashes, JWT access tokens |
| Virtual account provisioning | Implemented | New backend accounts receive a $10,000.00 virtual wallet balance and an empty portfolio |
| LIVE vs SANDBOX environments | Implemented | Confirmed mode switching, forced sign-out, separate backend/browser-local accounts, cross-tab state protection |
| Dashboard and KPI summary | Implemented | Total value, cash, unrealized P&L, return percentage, gateway/paper-trading status, connectivity banner |
| Historical chart | Implemented | Candlestick and area views; 5D, 1M, 3M, and 1Y periods from Yahoo Finance via the Python service |
| Instrument selector and latest price | Implemented | Searchable preset instrument list in the UI; latest price fetched through the Java gateway |
| Paper order execution | Implemented | Buy and sell orders against virtual cash/holdings with backend price lookup, validation, locking, and idempotency |
| Order recovery protections | Implemented | Persisted pending LIVE order records, reload reconciliation, verified completion, conflict blocking |
| Portfolio and P&L | Implemented | Open positions with average cost, current price, market value, unrealized P&L; backend computes values on read |
| Transaction history | Implemented | Newest-first list of simulated BUY/SELL transactions with refresh |
| AI Signal Intelligence | Implemented | `BUY`/`SELL`/`HOLD` signal, confidence display, reasoning, and disclaimer; depends on Groq and external data |
| Watchlists and saved AI signals | Not wired | Tables exist in Flyway migrations, but no APIs, repositories, or UI use them |
| Multi-stock workspace | Future improvement | Backend/portfolio can hold multiple symbols, but the UI works on one active symbol at a time |

## Accounts and authentication

- Registration accepts `username`, `email`, and `password`; passwords are BCrypt-hashed before storage. Usernames and emails are unique.
- Registration runs in a transaction that creates the user, a virtual wallet (default $10,000.00) and a portfolio (default total value $10,000.00). On success the UI switches to the login form.
- Login accepts `email` and `password` and returns a signed JWT valid for 24 hours by default. Protected API calls send `Authorization: Bearer <token>`.
- The app shell shows the authenticated username, a sign-out action, and recognized session-change notices. Logout clears the browser-held JWT/session state; there is no server-side token revocation list in the current code.
- Profile data (`GET /api/user/profile`) exposes username, email, role, and created timestamp for the authenticated account.
- No password reset, email verification, multi-factor authentication, social login, or account deletion flow exists in the current source.

## LIVE vs SANDBOX modes

The environment toggle appears on the authentication page and in the top bar. Both modes are paper trading, but they use different data and accounts:

| Behavior | LIVE | SANDBOX |
| --- | --- | --- |
| Account location | PostgreSQL through the Java gateway | Browser `localStorage` (`apex_sandbox_db`) with role `LOCAL_DEMO` |
| Credentials | BCrypt-verified backend account; JWT issued by Java | Browser-local demo record; password digest is unsalted SHA-256 for local simulation only |
| Market data | Python service using `yfinance`/Yahoo data through Java | Locally generated random walk from a small preset price table |
| AI signals | Python RSS + Chroma + Groq pipeline through Java | Randomly selected local demo signal |
| Portfolio/trades | Backend-owned, transactional, idempotency-protected | Browser-local simulated account and trades |
| Account transfer | None | None; accounts and balances stay separate when switching |

Switching environment:

- Shows a confirmation dialog explaining that accounts/balances are separate and no transfer occurs.
- Requires sign-out and blocks switching while any order submission is active in the tab or, when Web Locks is available, across tabs.
- Commits mode and cleared auth state atomically under browser locks; if the browser does not support Web Locks, the transition fails closed (`CROSS_TAB_LOCK_UNAVAILABLE`) rather than changing state unsafely.
- Announces the new environment in a polite live region for assistive technologies.
- Never automatically falls back from LIVE to SANDBOX when a trade result is unknown; network failures preserve the selected mode and surface an API-unavailable state.

SANDBOX is a convenience/demo environment, not a security boundary. Its data lives in browser storage and can be viewed or changed by anyone with access to the browser profile; do not use real credentials there.

## Dashboard and historical chart

After sign-in, the protected dashboard is organized into four shell sections: **Terminal**, **Portfolio**, **Analytics**, and **Activity**.

- **KPI cards:** total portfolio value, available cash, unrealized P&L (sum of position unrealized P&L), and total return percentage. Each shows an unavailable/loading state if its source request fails.
- **Gateway strip:** displays the paper-trading-only messaging and environment/status labels. It is informational UI, not an authorization control.
- **Connectivity banner:** appears for transport/gateway failures (for example network error, 502/503/504) and explicitly notes that the current mode was preserved. Normal 4xx responses such as 400/401 do not trigger the global banner.
- **Historical chart:**
  - Switches between **Candles** and **Area** views.
  - Selects periods **5D**, **1M**, **3M**, or **1Y**; requests use the `1d` interval.
  - Shows the latest close and period percentage change when data is present.
  - Supports manual refresh, loading overlay, error display, and an empty-data message.
  - Data comes from the Java gateway (`GET /api/market/history/{symbol}`), which proxies the Python service backed by Yahoo Finance. In SANDBOX, data is generated locally.
- **Independent data loading:** wallet, portfolio, transactions, history, and signal requests are tracked in separate groups so a failure in one section does not replace another section's valid data with stale or misleading values.

## Instrument selection and paper orders

- The order desk provides a searchable instrument list with the preset symbols `AAPL`, `MSFT`, `TSLA`, `BTC`, `ETH`, `GOOGL`, and `NVDA`. Selecting a symbol updates the active chart, price, order desk, and signal card.
- The selected symbol's latest price is fetched from the Java gateway when the symbol or session changes; it is not a streaming quote feed. If no valid price is available, the UI shows an unavailable state and prevents submission.
- Orders are market-style paper `BUY` or `SELL` operations. The frontend's estimated total uses the currently displayed price for guidance only; the backend independently fetches and validates the execution price before writing.
- The frontend quantity control accepts whole numbers of at least 1 and offers 25%, 50%, 75%, and 100% quick-fill actions based on available cash for buys or owned shares for sells. The backend additionally supports fractional quantities up to 4 decimal places and validates the maximum.
- The order desk shows the owned quantity of the active symbol, an estimated remaining balance, and enables/disables submission based on price availability, positive quantity, sufficient cash/shares where known, session validity, and in-flight state.
- Successful execution returns and displays the symbol, quantity, execution price, total cost/proceeds, and remaining virtual balance. The dashboard then reloads wallet/portfolio/transactions.
- Backend failures (for example insufficient funds, insufficient shares, invalid input, upstream price failure, trade conflict) are shown as error messages without fabricating a success state.

### Trade safety and recovery in the UI

- Each LIVE order submission generates a secure idempotency key and persists a pending record keyed by mode and user before sending the request.
- Reloading the page reconciles pending records. A `SUBMITTING` record becomes `UNKNOWN` under locks; unresolved records are shown as recovery conflicts and block new orders unless safely retryable/acknowledgeable.
- Corrupt JSON, invalid shapes, identity mismatches, mismatched keys/payloads, or unreadable storage are treated as blocking conflicts rather than empty slots; original bytes are not overwritten.
- A successful trade clears the pending record only after the result payload is verified to match the order and expected financial fields. Cleanup failures are surfaced instead of hiding a completed trade.
- In-flight orders engage shared activity locks so mode changes cannot race an order in the same tab or across tabs where Web Locks are supported.
- SANDBOX orders execute against local storage without persisting a LIVE-style pending recovery record.

For the backend locking/idempotency design, see [Architecture](ARCHITECTURE.md#3-trade-execution-and-concurrency-design) and [API](API.md#trades-and-idempotency). For tests, see [Testing](TESTING.md).

## Portfolio and transaction history

- **Portfolio table:** lists open non-zero positions with symbol, quantity, average cost, current price, market value, and unrealized P&L. Clicking a position selects that symbol for the terminal. The refresh button reloads wallet, portfolio, and transactions.
- **Valuation:** the Java `PortfolioService` fetches each open position's latest price, computes market value and unrealized P&L, adds cash balance to get total value, and compares total value with the $10,000.00 starting value for return percentage. It does not update the stored `portfolios.total_value` or `total_return_percent` columns.
- **Transaction history:** displays newest-first transactions with symbol, type, quantity, price, total amount, and timestamp. Records are appended by simulated buys/sells; there are no deposit, withdrawal, dividend, fee, or corporate-action transaction types.

## AI Signal Intelligence

- The card displays the active symbol's current AI signal (`BUY`, `SELL`, or `HOLD`), a confidence gauge (mapped from `HIGH`/`MEDIUM`/`LOW` or numeric confidence when supplied), the reasoning text, and the price used by the Python signal pipeline.
- Signals are generated on request by `GET /api/market/signal/{symbol}` through the Python pipeline: latest price -> Yahoo Finance RSS headlines -> in-memory Chroma retrieval -> Groq chat completion. The Python code validates the model response and errors instead of returning an invented signal if parsing fails.
- The UI includes an explicit disclaimer that trading involves risk and AI signals are indicative only. Signals are not guaranteed predictions or financial advice.
- Signal loading and failures are isolated to the signal card and do not make the price history or portfolio unreadable.
- **Dependencies:** live AI signals require outbound network access and `GROQ_API_KEY` for the Python service. Chroma data is in memory and does not persist across restarts. The `ai_signals` table is not written by this pipeline.

## Layout, accessibility, and presentation

- Responsive application shell with a persistent desktop sidebar and an off-canvas mobile navigation drawer.
- Mobile drawer uses dialog semantics, traps focus while open, marks background content `inert`, restores focus to the menu trigger on close, and closes when crossing to the desktop breakpoint. Shared `ConfirmDialog` is used for destructive/confirmation actions such as mode switching.
- Controls have labels or `aria-label` text; navigation buttons expose `aria-current` for the active section; status/error regions use appropriate `role="alert"`/`role="status"` and `aria-live` attributes.
- CSS includes a `prefers-reduced-motion: reduce` media query and the top bar shows a running UTC clock.

## Current limitations and non-features

- **Single active instrument:** only one symbol is charted/traded at a time; multi-symbol comparison workspaces and watchlists are future work.
- **Order scope:** market-style paper buy/sell only; no limit/stop orders, short selling, margin, options, fractional UI input (fractional quantities are accepted only through the API), or real brokerage routing.
- **No live streaming:** data refreshes on navigation/parameter changes or manual refresh; no WebSocket/SSE push.
- **Unwired tables:** `watchlists` and `ai_signals` migrations exist but have no API/service/UI implementation.
- **Accounts:** no password reset, email verification, MFA, account settings, or admin console.
- **Observability/operations:** no application analytics, audit dashboard, background job scheduler, or production monitoring integration.
- **Deployment:** Docker Compose is local-development configuration and is not hardened or parameterized for production secrets.

See [Project Status](PROJECT_STATUS.md) for the distinction between completed, partially verified, and future work.
