# Architecture

This document describes the implemented architecture of ApexTrade AI as of `main` commit `669cd66` (2026-12-19). Source code remains authoritative. For the product boundary, read this first: **ApexTrade AI is a paper-trading simulator, not a production brokerage or real-money execution system.**

## 1. System context and boundaries

ApexTrade AI separates market information from simulated execution:

- The **React frontend** renders the terminal and calls the Java gateway only. It never sends an order to a real broker or exchange.
- The **Java gateway** owns authentication and the virtual financial system of record: users, cash balances, positions, transactions, and trade idempotency records.
- The **Python service** supplies market prices, historical OHLCV bars, news retrieval, and AI-generated signals. It does not read or write the trading database.
- **PostgreSQL** stores virtual money and holdings. Balances start at $10,000.00 of simulated cash per registered user.
- **External providers** (Yahoo Finance via `yfinance`, Yahoo Finance RSS, and Groq) are read-only data/model sources. Their availability and outputs are not guaranteed.

The Java application refuses to start unless `trading.mode` resolves to `PAPER` (case-insensitive). There is no brokerage adapter or real-order path in the codebase.

```mermaid
flowchart TB
    subgraph Browser
        UI["React 19 UI<br/>Dashboard, TradingPanel, CandleChart, SignalIntelligence"]
        API["API service module<br/>api.js + tradeExecution/recovery/activity"]
        Store[("localStorage + sessionStorage<br/>auth identity, mode, sandbox DB, pending trades")]
        UI --> API
        API --> Store
    end

    subgraph Java["Java 21 / Spring Boot 3.2 gateway :8080"]
        SEC["Spring Security + JwtAuthFilter"]
        CTRL["Controllers<br/>auth, market, user, wallet, portfolio, trade, transactions"]
        TS["TradeService + TradeExecutionService"]
        MF["GlobalExceptionHandler<br/>ApiException error contract"]
        SEC --> CTRL
        CTRL --> TS
    end

    subgraph Data["PostgreSQL 15 :5432"]
        PG[("users, wallets, portfolios,<br/>positions, transactions,<br/>trade_idempotency")]
    end

    subgraph Python["Python 3.11 / FastAPI service :8000"]
        PYM["main.py endpoints<br/>/health /price /history /signal"]
        RAG["news_fetcher + Chroma vector store<br/>+ signal_generator"]
        PYM --> RAG
    end

    EXT1["Yahoo Finance<br/>yfinance"] --> PYM
    EXT2["Yahoo Finance RSS"] --> RAG
    EXT3["Groq API"] --> RAG

    API -->|"HTTP JSON /api/*<br/>Bearer JWT for protected endpoints"| SEC
    CTRL -->|"JPA + Flyway migrations"| PG
    TS -->|"RestTemplate JSON"| PYM
```

## 2. Components

### 2.1 Frontend (`frontend/`)

- React 19 + Vite 6 + React Router 6 single-page application; Tailwind CSS 4 for styling; Recharts for the historical chart; Lucide icons.
- Routes: `/login` and `/signup` (public auth page), `/dashboard` (protected), `/` redirects to `/dashboard`, and unknown routes redirect to `/dashboard`.
- `AuthProvider` / `useAuth` manage authentication state, per-tab accepted sessions, API environment (`LIVE` or `SANDBOX`), and logout.
- `src/services/api.js` is the single API client. It uses a hardcoded base URL of `http://localhost:8080/api`; there is no Vite environment-variable override in the current source. A comment in the file notes the Docker-network alternative `http://java-service:8080/api`, but the checked-in constant is `localhost:8080`.
- `src/services/tradeExecution.js`, `tradeRecovery.js`, and `tradeActivity.js` implement idempotent order dispatch, pending-order recovery, verified-result matching, and cross-tab in-flight activity tracking.
- The UI calls only Java endpoints. In `SANDBOX` mode, request failures are handled locally by the API module's browser-local simulation; no Python or Java call is made for sandbox data.

### 2.2 Java gateway (`backend-java/`)

- Spring Boot 3.2.0, Java 21 target, Spring Web, Spring Data JPA, Spring Security, Bean Validation, Flyway, PostgreSQL driver, JJWT 0.11.5, Lombok.
- Stateless JWT security:
  - Spring Security permits `OPTIONS /**`, `/api/auth/**`, `/api/market/**`, and `/error`; all other routes require authentication.
  - `JwtAuthFilter` reads `Authorization: Bearer <token>`, validates HS256 tokens using `jwt.secret`, and puts the user UUID into the security context as the principal.
  - `jwt.expiration` is set in `application.properties` to 86,400,000 ms (24 hours).
  - `SecurityConfig` disables CSRF and uses `SessionCreationPolicy.STATELESS`.
- `CorsConfig` allows only `http://localhost:5173` and `http://localhost:3000` with GET/POST/PUT/DELETE/OPTIONS and credentials.
- `RestTemplate` connect/read timeouts default to 2,000 ms / 10,000 ms via `TRADE_HTTP_CONNECT_TIMEOUT_MS` and `TRADE_HTTP_READ_TIMEOUT_MS`.
- Startup guard `TradingModeGuard` rejects any startup mode other than `PAPER`.
- `GlobalExceptionHandler` normalizes `ApiException`, validation, malformed-request, database-integrity, lock/timeout, and unexpected errors into the `ErrorResponse` schema. Auth controller registration/login exceptions are caught locally and return `{ "error": ... }` instead.
- Flyway runs migrations `V1` through `V9`; Hibernate uses `ddl-auto=validate` to check entity mappings against the migrated schema.

### 2.3 Python market and signal service (`backend-python/`)

- FastAPI app in `main.py`, run by Uvicorn on port 8000 (`Dockerfile` uses `python:3.11-slim`).
- Endpoints:
  - `GET /health` for container health checks.
  - `GET /price/{symbol}`: validates `^[A-Z]{1,10}$`, fetches the latest close from the last five daily bars via `yfinance`, returns a two-decimal USD price.
  - `GET /history/{symbol}?period=1mo&interval=1d`: validates symbol, allowed periods, and allowed intervals; returns OHLCV rows.
  - `GET /signal/{symbol}`: fetches latest price, pulls up to 10 Yahoo Finance RSS headlines, stores article text in an in-memory Chroma collection, queries relevant chunks, and calls Groq chat completions with a prompt requesting `SIGNAL`, `CONFIDENCE`, and `REASONING`.
- `GROQ_MODEL` defaults to `openai/gpt-oss-20b`. `GROQ_API_KEY` is read from the environment (loaded by `python-dotenv` from `.env`); the client is constructed at import time.
- `rag/vector_store.py` uses `chromadb.Client()` in memory with the default embedding function. Index data is lost on process restart. The Docker build warms the embedding model during image build to avoid first-request downloads.
- LLM/provider failures are mapped to safe messages and status codes (`SignalGenerationError`); raw provider payloads and credentials are not returned to callers. If the model response lacks a valid `BUY`, `SELL`, or `HOLD` signal, the service returns an error instead of fabricating a signal.
- Python CORS permits only `http://localhost:5173`. In normal operation the frontend does not call this service directly; the Java gateway does.

### 2.4 PostgreSQL schema (`backend-java/src/main/resources/db/migration/`)

```mermaid
erDiagram
    USERS ||--|| WALLETS : owns
    USERS ||--|| PORTFOLIOS : owns
    USERS ||--o{ TRANSACTIONS : records
    USERS ||--o{ WATCHLISTS : has
    USERS ||--o{ TRADE_IDEMPOTENCY : claims
    PORTFOLIOS ||--o{ POSITIONS : holds
    AI_SIGNALS {
        uuid id
        varchar symbol
        varchar signal
        integer confidence
        text reason
        timestamp created_at
    }
```

| Migration | Table / change | Notes |
| --- | --- | --- |
| `V1__create_users.sql` | `users` | Unique username and email, BCrypt password hash column, default role `TRADER`, timestamps |
| `V2__create_wallets.sql` | `wallets` | One wallet per user, default `cash_balance` 10,000.00, cascade delete with user |
| `V3__create_portfolios.sql` | `portfolios` | One portfolio per user, default `total_value` 10,000.00, cascade delete with user |
| `V4__create_positions.sql` | `positions` | Unique `(portfolio_id, symbol)`, quantity and average cost, cascade delete with portfolio |
| `V5__create_transactions.sql` | `transactions` | Append-only history rows with user FK, symbol, type, quantity, price, total amount |
| `V6__create_watchlists.sql` | `watchlists` | Schema exists; no Java entity, repository, service, or UI wiring in current source |
| `V7__create_ai_signals.sql` | `ai_signals` | Standalone table; Python does not write it and no Java/API wiring exists in current source |
| `V8__add_trade_constraints.sql` | Constraints | Adds `wallets.cash_balance >= 0` and `positions.quantity > 0` as `NOT VALID` check constraints |
| `V9__add_trade_idempotency.sql` | `trade_idempotency` | Unique `(user_id, idempotency_key)`, operation check `BUY`/`SELL`, SHA-256 hash format check, response pair/status checks, created-at index |

`PortfolioService` computes total market value, cash, and return dynamically on read. It values each open position with a fresh Python price lookup, adds wallet cash, and calculates return against the $10,000 starting value. The persisted `portfolios.total_value` and `total_return_percent` columns are not updated by the current trade flow.

## 3. Trade execution and concurrency design

### 3.1 Request flow

```mermaid
sequenceDiagram
    participant UI as React TradingPanel
    participant TC as TradeController
    participant TS as TradeService
    participant PY as Python /price/{symbol}
    participant TX as TradeExecutionService
    participant DB as PostgreSQL

    UI->>TC: POST /api/trade/buy or /sell<br/>Bearer JWT, body {symbol, quantity}<br/>optional Idempotency-Key
    TC->>TS: buy/sell(userId, symbol, quantity, key)
    TS->>TS: Normalize symbol, validate quantity and key<br/>Compute canonical SHA-256 request hash
    TS->>DB: Fast-path lookup of existing idempotency row
    alt Existing complete matching response
        TS-->>UI: 200 stored body, Idempotency-Replayed: true
    end
    TS->>PY: GET /price/{normalizedSymbol}<br/>outside any database transaction
    PY-->>TS: { symbol, price, currency }
    TS->>TX: applyBuy/applySell(userId, symbol, quantity, price, key, hash)
    rect rgb(238, 246, 255)
        Note over TX,DB: One READ COMMITTED transaction, rollback on any exception
        TX->>DB: set_config('lock_timeout', configured timeout, true)
        TX->>DB: INSERT idempotency claim ON CONFLICT DO NOTHING
        TX->>DB: SELECT portfolio FOR UPDATE (PESSIMISTIC_WRITE)
        TX->>DB: Validate/update wallet and position; insert transaction<br/>Complete idempotency response row
    end
    TX-->>UI: 200 JSON body (or mapped conflict/error)
```

### 3.2 Safety properties implemented in source

- **Price lookup happens before the write transaction.** `TradeService` is not transactional and calls Python before invoking `TradeExecutionService`, so no JDBC connection or database row lock is held during the HTTP call.
- **Validation before any side effect:** symbol is trimmed/uppercased and must match `^[A-Z]{1,10}$`; quantity must be positive, at most 1,000,000, with scale at most 4; fetched price must be positive, at most 1,000,000, rounded to 2 decimals with `HALF_UP`; idempotency keys must match `^[A-Za-z0-9._~-]{1,100}$`.
- **Single write boundary:** all wallet, position, transaction, and idempotency mutations for a trade occur in one `@Transactional` method on `TradeExecutionService` using `READ COMMITTED` and rollback on exceptions.
- **Locking order:** the portfolio row for the authenticated user is locked with `PESSIMISTIC_WRITE` before wallet/position reads and writes. The documented future lock order is `portfolio -> wallet -> position`.
- **Lock timeout:** `trade.lock-timeout` defaults to `3s` and is applied to the local PostgreSQL transaction with `set_config('lock_timeout', ..., true)`. Lock or query timeout failures map to HTTP 409 `TRADE_CONFLICT`.
- **Financial checks:** buys require sufficient virtual cash; sells require an existing position with sufficient quantity. A full sell removes the zero-quantity position row. Database constraints independently reject negative wallet balances and non-positive quantities.
- **Idempotency:** with an `Idempotency-Key`, the first claim stores the canonical operation/symbol/quantity hash. A sequential replay of the same operation and payload returns the stored 200 body with `Idempotency-Replayed: true`; reusing the key for a different operation/symbol/quantity returns 409 `IDEMPOTENCY_CONFLICT` without mutation. Concurrent duplicates resolve to one mutation through the unique `(user_id, idempotency_key)` constraint and row lock. A failed trade rolls back its claim so the same key can be retried. Without a key, every request executes independently.
- **Multiple header values:** `TradeController` rejects more than one `Idempotency-Key` header with 400 `INVALID_IDEMPOTENCY_KEY`.

See [API](API.md) for the exact response bodies and error codes, and [Testing](TESTING.md) for the unit and Testcontainers suites that exercise these properties.

## 4. Frontend state, session, and recovery architecture

### 4.1 LIVE vs SANDBOX

- `LIVE` is the default when no valid mode state exists. Requests go to the Java gateway with the stored JWT; protected calls require authentication.
- `SANDBOX` is a browser-local demo environment. Account records, with a `LOCAL_DEMO` role, simulated balances/positions/transactions, and mock tokens live in `localStorage` under `apex_sandbox_db`. Sandbox price/history/signal responses are generated locally from a small preset price table with random variation. Sandbox accounts and LIVE accounts are completely separate and never merged.
- Switching mode requires a confirmation dialog, signs the user out, increments mode/auth revisions, and commits through cross-tab locks. Switching is refused while an order submission is in flight (tracked via `tradeActivity.js` and `navigator.locks`). If the browser lacks Web Locks support, transition operations fail closed rather than proceeding unsafely.

### 4.2 Identity and stale-response guards

- `api.js` tracks mode state with revision/nonce values and authentication state with a per-tab session ID, auth revision, and intent markers.
- A session is accepted only in the tab that explicitly logged in or registered, recorded in `sessionStorage` as `apex_accepted_session`. Another tab receiving changed storage does not silently adopt the new account; it invalidates its local view and asks the user to sign in there.
- Every request captures an identity snapshot (including a token snapshot kept in a private `WeakMap`, not exposed on the React identity object). Responses and errors are checked against current mode/session state; stale results are converted to `STALE_CONTEXT` errors and cannot populate the UI.
- Pending state intents are reconciled on app startup so interrupted logout, login, or mode-switch multi-key writes repair conservatively to a signed-out state.

### 4.3 Order recovery

- For LIVE orders, the frontend generates an idempotency key (UUID via `crypto.randomUUID` with a secure fallback) and persists a pending-order record keyed by mode and user before dispatch.
- Record statuses progress from `SUBMITTING` to `UNKNOWN`, `COMPLETED`, or `CONFLICT` with validated transitions. Corrupt, mismatched, or unreadable pending records block new orders instead of being overwritten or discarded.
- A trade request uses `allowSandboxFallback: false`: an unknown transport outcome in LIVE mode never silently switches to SANDBOX and never discards the pending idempotency key. After reload, an unresolved record can be retried only after verification/lock guards; a confirmed 2xx body must match the expected order shape before the pending record is cleared.
- In SANDBOX mode, orders are simulated locally; the frontend test suite confirms that SANDBOX orders do not persist a LIVE-style pending recovery record.

### 4.4 Error isolation and logging

- Dashboard data requests run in independent groups (wallet/portfolio/transactions and history/signal). One failed group does not mask or replace another group's successful data. A connectivity banner is shown only for transport/gateway failures, not normal 400/401 responses; signal failures remain local to the signal card.
- The API client sanitizes logged objects by redacting keys matching `password`, `token`, `secret`, or `authorization`, and redacts `Authorization` and `Idempotency-Key` request headers. Browser console logging is still development-oriented.

## 5. Deployment topology

The checked-in `docker-compose.yml` defines four services on a bridge network named `trading-net`:

| Service | Image/build | Host port | Internal dependency / notes |
| --- | --- | --- | --- |
| `postgres` | `postgres:15-alpine` | `5432:5432` | Named volume `postgres_data`; `pg_isready` health check |
| `python-service` | Build `./backend-python` | `8000:8000` | Loads `env_file: ./backend-python/.env`; HTTP health check against `/health` |
| `java-service` | Build `./backend-java` | `8080:8080` | Waits for PostgreSQL healthy and Python started; gets `DB_URL`, `DB_USER`, `DB_PASS`, and `PYTHON_SERVICE_URL=http://python-service:8000` |
| `frontend` | Build `./frontend` | `5173:80` | Multi-stage Node build served by nginx (SPA fallback to `index.html`); depends on `java-service` |

Important deployment details:

- The frontend bundle calls `http://localhost:8080/api` from the user's browser. nginx does not proxy `/api`; the Java port is reachable directly on host port 8080.
- `docker-compose.yml` currently does not pass `JWT_SECRET` to `java-service`; unless the Java configuration is changed or an override is supplied, the Java service uses the development fallback from `application.properties`. Similarly, the Compose file contains local-development database credential fallbacks. Do not expose this stack as-is.
- PostgreSQL and the Python service are published on host ports, and the Python service has no authentication layer. Keep this topology local/trusted unless additional protections are added.
- The Python container's build warms the Chroma embedding model. See [Setup](SETUP.md) for commands and environment variables and [Security](SECURITY.md) for the security posture and hardening gaps.

## 6. Design limitations and future architecture work

- **Single active symbol UI:** the backend schema and APIs can hold multiple positions and accept any valid ticker, and the frontend can switch the active symbol, but the dashboard analyzes and trades one active symbol at a time. Side-by-side multi-symbol workspaces, comparison views, and watchlists are future work.
- **Unwired schema tables:** `watchlists` and `ai_signals` exist only as migrations; there are no APIs, repositories, or persistence flows using them yet.
- **No real-time streaming:** the UI fetches data on demand on mount/symbol/period/identity changes or manual refresh; there are no WebSockets, SSE, or background polling loops.
- **Synchronous AI pipeline:** signal generation is a synchronous HTTP request chain (price -> RSS -> Chroma -> Groq). It depends on external network services and the configured Groq key; the vector index is per-process and non-persistent.
- **Local-grade security:** see [Security](SECURITY.md). Production concerns such as TLS, secret management, token revocation, rate limiting, and audit logging are not implemented.
- **Paper-only boundary:** no brokerage integration, real order routing, deposits/withdrawals, shorting, margin, or order types beyond market-style paper buy/sell exist. See [Project Status](PROJECT_STATUS.md).
