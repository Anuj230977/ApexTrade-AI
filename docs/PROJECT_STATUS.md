# Project Status

**Snapshot:** GitHub `main` / `origin/main` at `669cd66f4645cdadb275d21e0373117e7e3b33b4` (2026-12-19). This is an implementation-based status summary, not a release certification or production-readiness claim.

> ApexTrade AI is a **paper-trading simulator**. The project implements a `PAPER`-only Java backend and no real brokerage order route. The UI's `LIVE` mode means live backend gateway/external data, not live-money trading.

## Overall status

The repository contains a functional full-stack local paper-trading application: React dashboard, Spring Boot authentication and financial API, FastAPI market/signal service, PostgreSQL schema/migrations, and Docker Compose wiring. Core backend trade validation and concurrency/idempotency safeguards have automated unit and PostgreSQL integration coverage. The application is still development-grade: the Compose stack has not been smoke-tested end to end, the Python service has no automated test suite, frontend ESLint is blocked by its existing configuration error, and deployment secrets/network controls need hardening.

## Completed and verified in source

| Area | Status and evidence |
| --- | --- |
| Paper-only backend guard | Java startup rejects `trading.mode` values other than `PAPER`; `TradingModeGuardTest` covers accepted/rejected modes. No real broker adapter or order-routing code is present. |
| Account and session API | Registration/login, BCrypt password hashes, JWT issuance/verification, stateless protected routes, browser-side session/mode identity checks, logout, and profile retrieval exist. |
| Virtual account provisioning | New Java accounts provision a wallet with $10,000.00 simulated cash and an empty portfolio. |
| Market gateway | Java proxies Python price, history, and signal routes with configured HTTP timeouts and structured upstream error translation. |
| Trade validation and financial safety | Symbol/quantity/key/price validation, BigDecimal calculations, insufficient-cash/share checks, transactional write boundary, portfolio pessimistic lock, lock timeout, and database checks are implemented. |
| Trade idempotency and recovery | Optional per-user `Idempotency-Key` storage/replay/conflict handling is implemented in Java. Frontend LIVE order persistence, pending-state validation, retry/recovery guards, verified completion, and cross-tab coordination are implemented. |
| Database schema | Flyway migrations V1-V9 define user, wallet, portfolio, position, transaction, watchlist, AI-signal, financial-constraint, and idempotency structures. Integration testing validated/applied all nine migrations to PostgreSQL 15.20. |
| Dashboard and account activity | Responsive dashboard, summary values, portfolio position table, transaction list, symbol selection, historical chart, paper buy/sell UI, and signal card are present. |
| LIVE/SANDBOX behavior | Backend-backed LIVE and browser-local SANDBOX data/accounts are implemented as separate paper environments. Mode switches confirm and sign out; unknown LIVE trade outcomes do not trigger automatic fallback. |
| Python service | FastAPI health, quote, history, and AI signal endpoints plus Yahoo Finance RSS/Chroma/Groq signal pipeline are implemented. Signal errors avoid fabricating an unsupported BUY/SELL/HOLD result. |
| Automated suites/build | Frontend tests: 48/48 pass; Java unit tests: 48/48 pass; Java Testcontainers integrations: 14/14 pass; frontend production build passes. See [Testing](TESTING.md) for commands, dates, and limitations. |
| Documentation | This documentation set describes the current source behavior and identifies known gaps; source remains authoritative. |

## Partially verified and known issues

| Area | Current status / boundary |
| --- | --- |
| Frontend lint | `npm run lint` fails before linting source due to `reactHooks.configs.flat.recommended` being undefined at `frontend/eslint.config.js:13` under ESLint 9.39.4. No source cleanliness conclusion is available. |
| Full Compose runtime | `docker-compose.yml` defines PostgreSQL, Python, Java, and nginx frontend services, but the complete stack was not started or smoke-tested during this documentation task. Testcontainers integration tests exercise Java with PostgreSQL only. |
| Python tests | No Python automated test files or test configuration are present; provider/data pipeline behavior is not covered by the frontend/Java suites. |
| External providers | Yahoo Finance, Yahoo RSS, embedding-model downloads, and Groq depend on network/service availability and were not claimed as end-to-end verified. |
| Browser testing | Frontend tests run in Node and include static wiring assertions; no browser E2E/accessibility automation suite is configured or executed. |
| Coverage | No test coverage report or coverage percentage is available. |
| LIVE/SANDBOX labels | `LIVE` refers to backend/external data; both modes are simulated trading. Product copy and deployment contexts should preserve this distinction. |
| Local development defaults | Development DB fallbacks and a development JWT signing fallback remain in tracked configuration. The Compose file does not inject `JWT_SECRET`. Do not deploy the checked-in defaults. See [Security](SECURITY.md). |
| Security posture | No TLS configuration, Python authentication, rate limiting, production secret management, JWT revocation, or production monitoring is implemented. |
| API client configuration | Frontend Java gateway base URL is hardcoded to `http://localhost:8080/api`; no Vite environment variable override currently exists. |
| Schema completeness | `watchlists` and `ai_signals` are created by migrations but are not connected to current API/repository/UI flows. Persisted portfolio total columns are not maintained by trade writes; current portfolio values are calculated on read. |
| Trading support | One active instrument is selected at a time; user portfolio data can contain multiple positions, but the dashboard is not a multi-stock comparison/workspace. |
| Repository hygiene history | Historical generated jar/classes, Python bytecode, and duplicate docs were removed from the current tree, but those earlier objects remain in reachable Git history. Secret audit found no actual credential exposure in the inspected artifacts. |

## Planned / suggested future improvements

The repository does not include dated delivery commitments or an authoritative roadmap. The following are future improvements inferred from the current gaps; they are **not claims of scheduled work**:

1. **Multi-stock support:** add a portfolio-wide or configurable multi-symbol workspace, comparison charts, watchlist management, and richer symbol discovery instead of requiring a single active symbol. Existing backend positions and valid-symbol APIs provide a basis, but watchlist migrations are not wired up.
2. **Testing and CI:** fix the ESLint flat-config/dependency mismatch in a separately reviewed change; add Python unit tests for input validation, provider error classification, and signal parsing; add a browser E2E test for auth, mode transitions, order recovery, and mobile navigation; publish coverage and run pinned Java 21/Node 20 CI. No repository CI workflow was found in the audited tree.
3. **Full-stack verification:** add a reproducible Compose smoke test that starts all services, waits for health, exercises registration/login, market data, a paper trade, portfolio/transactions, and reports signal provider skips explicitly.
4. **Deployment hardening:** require externally supplied DB and JWT secrets, remove development fallbacks outside local profiles, avoid publishing internal Python/PostgreSQL ports, configure TLS/CORS/CSP, and document an explicit trusted deployment boundary.
5. **Account security:** consider token revocation/refresh design, login abuse/rate limiting, password reset and email verification, and safer browser credential storage.
6. **Observability and provider resilience:** add health/readiness/dependency checks, bounded retries/circuit breaking where safe, sanitized structured logs, and clear stale/delayed quote timestamps. Do not retry an uncertain trade without its original idempotency key.
7. **Data lifecycle:** define retention/cleanup for idempotency rows, persistent or intentionally ephemeral signal/news indexing, and maintenance/backups for PostgreSQL. No idempotency-retention scheduler is implemented now.
8. **Frontend delivery:** make API base URL a runtime/build-time setting, consider bundle splitting (the latest build warned about a 745.45 kB minified JavaScript chunk), and verify desktop/mobile behavior in supported browsers.

## Current verification snapshot

Commands were run on 2026-12-19 from the project directories:

```bash
# frontend/
npm test                    # 48 passed, 0 failed
npm run build               # passed; large-chunk warning
npm run lint                # blocked by existing eslint.config.js error

# backend-java/
mvn test                    # 48 passed, 0 failures/errors/skips
mvn -Dtest='*IT' test        # 14 passed, 0 failures/errors/skips; Docker/Testcontainers
```

The test/build environment used Node.js 24.4.1 and Java 24.0.2. The project frontend container is Node 20; the Java source targets release 21 and its container uses Temurin 21. These local runs are not equivalent to a pinned CI matrix. Docker Testcontainers was available for Java integration tests; the multi-service Compose stack was not run. See [Testing](TESTING.md) and [Setup](SETUP.md).

## Security audit snapshot

**PASS — no genuine credential exposure detected** in the audited public GitHub `main` history (89 commits, 267 unique blobs reachable from commit `669cd66f4645cdadb275d21e0373117e7e3b33b4`). Development-only database/JWT fallback configuration and previously committed generated artifacts remain hygiene and hardening concerns, not a credential leak finding. See [Security](SECURITY.md) for scope, artifact history, residual risks, and recommendations.
