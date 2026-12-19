# ApexTrade AI Documentation

Source code is authoritative. The current guides below describe the implementation at GitHub `main` commit `669cd66` (2026-12-19). ApexTrade AI is a **paper-trading simulator**, not a production brokerage; `LIVE` means the backend gateway/data mode, not real-money execution.

## Current guides

- [Root README](../README.md) — product summary, stack, quick start, and verification overview.
- [Architecture](ARCHITECTURE.md) — service topology, API/data flow, trade transaction/locking design, database schema, browser session and recovery model.
- [Features](FEATURES.md) — implemented UI and paper-trading behavior, LIVE vs SANDBOX, current limitations.
- [API reference](API.md) — Java gateway and Python endpoints, payloads, errors, and idempotency contract.
- [Setup](SETUP.md) — Docker Compose and local setup, environment variables, verification and troubleshooting.
- [Security](SECURITY.md) — public Git history secret-audit verdict, development defaults, residual risks and handling guidance.
- [Testing](TESTING.md) — exact suites/commands/results, coverage limitations, and the known ESLint config failure.
- [Project status](PROJECT_STATUS.md) — verified implementation, partially verified areas, known issues, and suggested future work.

## Supplementary and phase documents

The documents below preserve implementation details or earlier project context. Some are dated and can contain conclusions that predate the current source; use the current guides above when an older statement conflicts with code or recent test results.

- [P0-2 trade safety](phases/P0-2_TRADE_SAFETY.md) — trade validation, financial checks, database constraints, PAPER-mode startup.
- [P0-3 concurrency and transaction safety](phases/P0-3_CONCURRENCY_SAFETY.md) — locking, idempotency, transaction boundaries, HTTP timeouts, and integration-test details.
- [Database guide](DATABASE.md)
- [Java backend notes](BACKEND_JAVA.md)
- [Python backend notes](BACKEND_PYTHON.md)
- [Deployment notes](DEPLOYMENT.md)
- [Older API reference](API_REFERENCE.md)
- [Older frontend guide](FRONTEND.md)
- [Older project overview](PROJECT_OVERVIEW.md)
- [Frontend current-state issues and fixes](FRONTEND_CURRENT_STATE_ISSUES_AND_FIXES.md)
- [Project audit and UI/UX handoff](PROJECT_AUDIT_AND_UIUX_HANDOFF.md)
- [JWT and yFinance incident note](INCIDENT_2026-06-30_JWT_AND_YFINANCE_FIX.md)

## Current verification at a glance

- Frontend tests: 48 passed; Vite production build passed with a large-chunk warning.
- Java unit tests: 48 passed; Java Testcontainers/PostgreSQL integration tests: 14 passed.
- Frontend lint is blocked before source linting by a pre-existing ESLint flat-config error at `frontend/eslint.config.js:13`.
- No Python automated test suite, browser E2E suite, or full Compose smoke result is recorded.
- Public `main` history secret audit: **PASS**, no genuine credential exposure detected; development-only credential fallbacks and historical generated artifacts are documented as residual concerns.

See [Testing](TESTING.md) and [Security](SECURITY.md) for scope and details.
