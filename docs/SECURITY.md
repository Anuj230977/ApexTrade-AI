# Security and Secret Audit

## Executive verdict: PASS

A read-only audit of the public GitHub `main` branch at commit `669cd66f4645cdadb275d21e0373117e7e3b33b4` and **all 89 commits / 267 unique file blobs reachable from that branch** found **no genuine exposed credential**. No credential values are reproduced in this document.

The audit found development-only database/JWT fallback configuration in tracked source, and historical build/cache artifacts that should not have been committed. Neither was identified as a genuine credential exposure. The development fallbacks are a security risk if reused beyond a local environment; replace them before any shared deployment.

> **Scope:** this verdict applies to the reachable public Git history scanned. It does not certify local ignored files, future commits, dependencies, deployed environments, or GitHub branches/objects not reachable from the audited `origin/main` ref.

## Audit scope and findings

The scan covered filenames and contents across the reachable history for:

- `.env` and `.env.*` files; private keys/certificates and credential/service-account files.
- Common provider tokens and credentials (Groq, OpenAI/OpenRouter, Google, GitHub, AWS, Slack, Stripe), private-key blocks, literal JWTs, and credential-bearing connection URLs.
- Password/API-key/secret-like assignments in source, config, scripts, Compose, and Docker files.
- Local database/data dumps, logs, network captures, archives, build outputs, Python bytecode, and tracked personal/local files.

| Category | Result |
| --- | --- |
| `.env` / `.env.*` in reachable history | None found |
| Private-key/certificate or credential files by name | None found |
| DB files, dumps, logs, captures, archives by filename | None found |
| Genuine provider/API credentials or private keys in content | None detected |
| Hardcoded credential-bearing database URLs | None detected |
| Literal JWT credentials | None detected |
| Development fallbacks | Present in `backend-java/src/main/resources/application.properties` and `docker-compose.yml`; classified as local-development placeholders, not actual leaked credentials |
| Historical generated/local artifacts | Present in earlier commits; details below; scans found no credential pattern in the inspected artifacts |

Common strings such as environment-variable names (`GROQ_API_KEY`, `JWT_SECRET`, `DB_PASS`), token-handling code, schemas, API examples, public frontend assets, and development fallback settings are not themselves proof of credential exposure. Values of fallback credentials are intentionally not repeated here.

### Historical non-secret artifacts

These items were found in older reachable commits; no credential pattern was detected in the scanned contents:

- At initial Java/frontend integration commit `e441d717` (2026-06-07), the history included `backend-java/target/apextrade-java-0.0.1-SNAPSHOT.jar` (~21.6 MB), its `.jar.original`, compiled `.class` files, Maven status/archiver output, `backend-java/target/classes/application.properties`, and public static asset `frontend/src/assets/hero.png`. The tracked Java `target/` directory was removed in `9d99be1` (2026-06-19). The old packaged jar contained 162 entries; no audited token/private-key/credential URL patterns were found. Its embedded `application.properties` held only the server port and Python service URL.
- `backend-python/__pycache__/main.cpython-312.pyc` appeared in the initial Python service commit `1b04b7c` (2026-06-06) and was removed in `ce32752` (2026-06-29).
- Obsolete duplicate documents under `docs/docs/` appeared in June history and were later removed in `106f21c` (2026-06-19). These were documentation, not credential files.

These are repository-hygiene findings, not leaked credentials. `.gitignore` now excludes generated Java targets, Python bytecode, environment files, and scratch paths; keeping such paths ignored does not remove existing Git history.

## Implemented security controls

### Paper-trading boundary and financial integrity

- `TradingModeGuard` prevents Java startup unless the resolved mode is `PAPER`; the application has no broker connector or real-order route.
- Backend trade requests validate symbol, positive quantity, precision/maximum limits, and fetched price. Java uses `BigDecimal` for persisted money and quantity calculations.
- A single transactional trade write boundary applies a per-portfolio pessimistic write lock with a configured database lock timeout; database constraints guard against negative cash and non-positive position quantity.
- Optional per-user idempotency keys protect retries against duplicate trade mutation and return a conflict on key/payload reuse. The frontend persists and validates unresolved LIVE order records and does not silently switch modes after an unknown trade outcome.
- Details and test evidence: [Architecture](ARCHITECTURE.md#3-trade-execution-and-concurrency-design), [API](API.md#trades-and-idempotency), [Testing](TESTING.md).

### Authentication and API handling

- Passwords are stored as BCrypt hashes by the Java authentication service.
- Authenticated Java routes use signed JWT bearer tokens with a 24-hour default expiry. The Spring Security chain is stateless and uses a JWT filter.
- Java scopes wallet, portfolio, profile, transactions, and trades to the UUID in the validated JWT principal.
- Python's signal provider errors are converted into safe messages; the signal pipeline avoids returning raw provider payloads or credentials.
- The frontend redacts authorization/idempotency headers and common password/token/secret fields in its API console logs, and checks session identity before applying asynchronous responses.

## Development defaults and residual risks

The repository is **not production-hardened**. These items need attention before any shared or public deployment:

1. **Development database defaults:** tracked `application.properties` and `docker-compose.yml` provide local fallback database credentials. Override `DB_PASS`/`POSTGRES_PASSWORD`, use unique credentials, and keep PostgreSQL private. Do not copy development defaults into a shared environment.
2. **Development JWT signing fallback:** `application.properties` contains a development-only default for `jwt.secret`. The checked-in `docker-compose.yml` does not pass `JWT_SECRET` to the Java container, so a Compose deployment may use that fallback. Supply a high-entropy secret of at least 32 bytes (for HS256) from a secret manager or protected runtime environment, and change the configuration so startup fails if it is absent outside local development.
3. **Browser storage and XSS exposure:** the Java JWT is held in browser `localStorage`; a successful same-origin script injection could read it. No Content Security Policy is configured in the checked-in nginx file. Add an appropriate CSP, prevent script injection, and consider a secure HttpOnly cookie/session design for a production deployment.
4. **No TLS termination:** Compose exposes HTTP services directly. Do not send real credentials over an untrusted network; use TLS at a trusted reverse proxy and restrict internal service access.
5. **Python API exposure:** Compose publishes port 8000, and the FastAPI app has no authentication. CORS is not an access-control mechanism. Keep the service on a private network or add authentication/firewall restrictions before exposing it beyond localhost.
6. **Hardcoded local CORS origins:** Java allows `localhost:5173` and `localhost:3000`; Python allows `localhost:5173`. Configure a deliberate allowlist for any non-local deployment.
7. **No rate limits or brute-force controls:** auth and market endpoints have no application-level request throttling, lockout, or abuse controls.
8. **JWT lifecycle:** there is no refresh-token flow, server-side revocation list, or logout token revocation; clearing frontend state does not invalidate a previously issued token before its expiry.
9. **Provider and market-data errors:** market endpoints can include upstream exception text in their string error detail. Review/sanitize upstream errors and logging in a deployment where provider messages could reveal internal infrastructure details.
10. **AI / financial safety:** AI output is not validated as investment advice or a reliable forecast. It is an indicative presentation only. Users should not treat it as financial advice or a promise of performance.
11. **Dependencies and supply chain:** this repository audit was not a dependency vulnerability assessment. No dedicated secret/dependency scanner (`gitleaks`, `trufflehog`, `detect-secrets`, `trivy`, `semgrep`, `bandit`, or `osv-scanner`) was installed in the audit environment. The manually scripted history scan is useful but cannot guarantee detection of every secret format or encoded credential.
12. **Local ignored files are out of scope:** local `.env`, IDE/database metadata, build output, and scratch files are not part of the public history scan. Verify local files before sharing a workstation/archive and do not add them to Git.

## Recommended handling

- Keep `backend-python/.env` local and untracked; provide `GROQ_API_KEY` from a secret manager in hosted environments.
- Override all database and signing-secret development defaults; never use the checked-in Compose settings on a public interface.
- Ensure `.env`, private keys, DB dumps, logs, and generated binaries remain ignored and are excluded from release archives.
- Add automated secret scanning in CI and dependency scanning as a separate review. A scanner result should be triaged rather than treated as a definitive verdict.
- If a genuine credential is ever found in any reachable public history, stop publishing it, revoke/rotate it with its provider, assess its usage, then follow a separately approved Git-history remediation plan. History rewriting was not performed for this documentation task.

See [Setup](SETUP.md#2-environment-variables-and-configuration) for configuration names and [Project Status](PROJECT_STATUS.md#partially-verified-and-known-issues) for follow-up items.
