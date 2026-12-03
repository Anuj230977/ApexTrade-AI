# ApexTrade AI Documentation

This directory is the human-readable reference for ApexTrade AI. Source code remains the authoritative implementation; these documents explain and link to it.

## Start Here

- [Project overview](PROJECT_OVERVIEW.md)
- [Java backend](BACKEND_JAVA.md)
- [Python backend](BACKEND_PYTHON.md)
- [API reference](API_REFERENCE.md)
- [Database guide](DATABASE.md)
- [Deployment](DEPLOYMENT.md)
- [Frontend guide](FRONTEND.md)

## Phase Reports

- [P0-2 trade safety](phases/P0-2_TRADE_SAFETY.md) — trade validation, financial checks, database constraints, and PAPER-mode startup.
- [P0-3 concurrency and transaction safety](phases/P0-3_CONCURRENCY_SAFETY.md) — locking, idempotency, transaction boundaries, HTTP timeouts, and integration-test plan.

## Product and Architecture Rules

ApexTrade AI distinguishes data from execution:

- Python/market-data providers supply real, delayed, or historical prices.
- Java owns authentication, virtual-wallet state, positions, and transaction history.
- Trades use simulated cash and holdings only; they do not place real brokerage orders.
- The application startup mode must be `PAPER`.
- `BigDecimal` is used for money and quantities; floating-point types are not used for financial calculations.

## Documentation Status

| Area | Status |
|------|--------|
| P0-1 build and branch baseline | Historical baseline recorded in project context |
| P0-2 trade safety | Implemented; unit tests passed; Flyway V8 has not been executed against PostgreSQL, and other database/runtime validation is deferred |
| P0-3 concurrency | Implemented in this phase; verification results recorded in the P0-3 phase report |
| Docker runtime | Testcontainers PostgreSQL 15 integration tests are opt-in (`*IT`) |

## Historical Documents

The following documents preserve older audit, incident, or UI-change context. They may contain dated conclusions and should be read together with current guides:

- [Project audit and UI/UX handoff](PROJECT_AUDIT_AND_UIUX_HANDOFF.md)
- [Frontend current-state issues and fixes](FRONTEND_CURRENT_STATE_ISSUES_AND_FIXES.md)
- [JWT and yFinance incident](INCIDENT_2026-06-30_JWT_AND_YFINANCE_FIX.md)

## Deferred Checks

Migrations V1–V9 were applied against PostgreSQL 15 in Testcontainers. The following remain deferred:

- Separate V8 constraint-enforcement tests and legacy dirty-row cleanup.
- Spring application startup test with non-PAPER modes.
- Docker Compose smoke testing.
- Frontend automated tests; `npm run lint` is currently blocked by a pre-existing ESLint config error.
- Idempotency retention cleanup scheduling.
