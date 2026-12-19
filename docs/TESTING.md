# Testing and Verification

This document records observed results on the repository snapshot `669cd66f4645cdadb275d21e0373117e7e3b33b4` (`main`, 2026-12-19). Results are point-in-time and may change with source, dependencies, provider behavior, or toolchain versions.

## Summary

| Area | Command | Result |
| --- | --- | --- |
| Frontend automated tests | `cd frontend && npm test` | **48 passed, 0 failed** using Node's built-in test runner |
| Frontend production build | `cd frontend && npm run build` | **Passed**; Vite emitted a warning that a minified JavaScript chunk is larger than 500 kB |
| Frontend lint | `cd frontend && npm run lint` | **Blocked by existing ESLint config error** at `frontend/eslint.config.js:13`; source lint did not run |
| Java unit tests | `cd backend-java && mvn test` | **48 passed, 0 failures, 0 errors, 0 skipped** |
| Java integration tests | `cd backend-java && mvn -Dtest='*IT' test` | **14 passed, 0 failures, 0 errors, 0 skipped**; Docker + PostgreSQL 15 Testcontainers required |
| Python automated tests | — | **No Python test suite or test configuration is present** in the repository |
| Browser E2E / Compose smoke tests | — | **Not run**; no browser automation suite is configured and the Compose application stack was not smoke-tested |
| Coverage | — | **Not measured**; no coverage report/plugin result is recorded |

## Frontend tests

### Run

```bash
cd frontend
npm test
```

This invokes `node --test`. The 48 tests span five files:

| File | Focus |
| --- | --- |
| `tests/pendingTradeStorage.test.js` | Pending trade record validation, storage failures, corrupt records, immutable identity/payload checks, legal state transitions |
| `tests/sessionTransitions.integration.test.js` | Mode/logout atomicity, cross-tab locks, blocked transitions during active orders, intent reconciliation after interrupted writes, fail-closed behavior without Web Locks |
| `tests/tradeExecution.integration.test.js` | Order dispatch/recovery across reloads, idempotency key/payload preservation, lock acquisition, malformed responses, verified completion and cleanup |
| `tests/tradeRecovery.test.js` | Recovery identity matching, retry classification, error classification, result validation, lock names |
| `tests/uiWiring.test.js` | Static integration/wiring checks for TradingPanel, price/session guards, refresh callbacks, completion acknowledgement, logout error handling |

**Observed result:** 48 passed, 0 failed (2026-12-19).

These are Node-level unit/integration and static-wiring tests. They do not mount the full React app in a browser, exercise a real browser DOM/accessibility tree, call external APIs, or verify deployed Compose networking.

### Build

```bash
cd frontend
npm run build
```

**Observed result:** passed with Vite 6.4.3; 2,217 modules transformed. The minified JavaScript bundle was reported as 745.45 kB (211.62 kB gzip), above Vite's default 500 kB chunk warning threshold. The build remains successful; code-splitting/bundle sizing has not been addressed in this documentation-only task.

### Lint: pre-existing blocker

```bash
cd frontend
npm run lint
```

**Observed result:** fails before linting source. ESLint 9.39.4 throws:

```text
TypeError: Cannot read properties of undefined (reading 'recommended')
    at frontend/eslint.config.js:13:31
```

The config accesses `reactHooks.configs.flat.recommended`, which is undefined for the installed `eslint-plugin-react-hooks` dependency/API shape. This is a configuration/dependency compatibility issue already present in the repository and was not changed because this task is limited to documentation. No conclusion about source lint cleanliness can be drawn from this failed command.

## Java tests

### Unit suite

```bash
cd backend-java
mvn test
```

Surefire's default naming includes `*Test` and does not include the opt-in `*IT` integration classes. The 48 unit tests ran across:

- `TradingModeGuardTest` (2)
- `TradeControllerTest` (4)
- `TradeRequestValidationTest` (3)
- `GlobalExceptionHandlerTest` (4)
- `TradeExecutionServiceTest` (13)
- `TradeServiceTest` (10)
- `IdempotencyRulesTest` (7)
- `TradeRulesTest` (5)

**Observed result:** 48 tests, 0 failures, 0 errors, 0 skipped; build success (2026-12-19).

Coverage includes PAPER startup guard behavior, trade request validation, API errors, idempotency-key validation/hashing/replay/conflict decisions, trade orchestration, transaction-boundary service behavior, insufficient funds/shares, response serialization/rollback behavior, and expected repository call order through mocks.

### PostgreSQL / Testcontainers integration suite

Requires Docker running and access to the `postgres:15-alpine` image:

```bash
cd backend-java
mvn -Dtest='*IT' test
```

This explicitly selects:

- `PriceFetchConnectionIT` (1 test): verifies market price fetch is not performed while holding the database connection/transaction boundary.
- `SerializationRollbackIT` (1 test): verifies serialization failure rolls back trade state and the idempotency claim.
- `TradeConcurrencyIT` (12 tests): verifies concurrent buy/sell invariants, single position creation, lock timeouts, idempotency replay/conflict and retry, migration/constraints, and database behavior.

**Observed result:** 14 tests, 0 failures, 0 errors, 0 skipped; PostgreSQL 15.20 Testcontainers; all nine Flyway migrations validated/applied; build success (2026-12-19).

The `*IT` suite is separate from `mvn test`; run both commands to execute both groups. The integration run used a Docker daemon. Testcontainers logs included an expected PostgreSQL lock-timeout message in the lock-timeout scenario; the test passed.

## Python verification

- No `test_*.py`, `*_test.py`, pytest configuration, or other Python automated test suite was found in the repository.
- No separate Python type-check, formatter, static-analysis, or security-scan result is recorded here.
- Python market and signal behavior depends on external Yahoo Finance, RSS, embedding-model, and Groq services. Unit-level logic may be manually inspected but those providers were not exercised as part of the Java or frontend suites.
- The Docker image's embedding warmup/build and full Docker Compose service startup were **not** run as part of this verification.

## Verification boundaries and remaining checks

- No browser end-to-end testing was run. UI behavior is partly checked through Node-level service tests and static wiring tests, not real browser execution.
- No Compose-stack smoke test was run (all four services together, signup/login, data fetch, trade, and signal). Testcontainers verifies Java against an ephemeral PostgreSQL database but is not a full-stack test.
- External market data and Groq signal availability/content are not deterministic and were not claimed as tested.
- No code coverage percentage is available. Tests should not be interpreted as exhaustive coverage of the application.
- The `npm run lint` failure blocks ESLint verification until its flat-config/dependency mismatch is fixed in a separately authorized source/config change.
- Local verification used Node.js 24.4.1 and Java 24.0.2 while the frontend Docker image uses Node 20 and Maven targets Java release 21 (the Java Docker image uses Temurin 21). The test/build results therefore do not replace a CI matrix using the exact container toolchains.

See [Setup](SETUP.md#5-frontend-and-backend-scripts) for commands and [Project Status](PROJECT_STATUS.md#partially-verified-and-known-issues) for areas needing follow-up.
