# ApexTrade AI

ApexTrade AI is a full-stack **paper-trading simulator** for learning and development. It combines a React dashboard, a Spring Boot trading gateway, a FastAPI market-data and AI-signal service, and PostgreSQL-backed virtual accounts.

> **Paper trading only.** ApexTrade AI is not a brokerage, exchange, investment adviser, or production trading platform. Orders use simulated cash and positions and never reach a real broker or market. AI signals and market data are indicative only and are not financial advice.

The `LIVE` label in the interface means the application is using the live **backend gateway**, real market data, and the configured AI provider. It does **not** mean real-money execution. The separate `SANDBOX` mode runs with local browser-simulated data and accounts. See [Features](docs/FEATURES.md#live-vs-sandbox-modes) for the exact distinction.

## Stack

| Layer | Technology | Responsibility |
| --- | --- | --- |
| Frontend | React 19, Vite 6, React Router 6, Tailwind CSS 4, Recharts | Authentication UI, paper-trading terminal, charts, portfolio, signals, transaction history, LIVE/SANDBOX mode switching |
| Java gateway | Java 21, Spring Boot 3.2, Spring Security, JPA/Hibernate, Flyway, PostgreSQL JDBC | Authentication and JWT handling, public market proxy, virtual wallet/portfolio/transaction ownership, paper trade execution and idempotency |
| Python service | FastAPI, yfinance, feedparser, Chroma, Groq SDK | Market price/history lookup, Yahoo Finance RSS news retrieval, in-memory news indexing, AI signal generation |
| Database | PostgreSQL 15 | System of record for users, virtual wallets, portfolios, positions, transactions, and trade idempotency records |
| Local orchestration | Docker Compose | PostgreSQL, Python service, Java gateway, and nginx-served frontend on a shared bridge network |

## Architecture at a glance

```mermaid
flowchart LR
    User[User browser] --> FE["React frontend<br/>Vite dev or nginx"]
    FE -->|"HTTP /api<br/>Bearer JWT for protected routes"| JAVA["Spring Boot gateway<br/>Auth, trading, portfolio"]
    JAVA -->|"JDBC / Flyway"| PG[("PostgreSQL 15<br/>System of record")]
    JAVA -->|"HTTP /price /history /signal"| PY["FastAPI market and signal service"]
    PY --> YF[Yahoo Finance via yfinance]
    PY --> RSS[Yahoo Finance RSS news]
    PY --> CHROMA["In-memory Chroma index"]
    PY --> GROQ[Groq API]
```

The frontend calls only the Java gateway. The Java gateway owns all virtual financial state and proxies market data requests to the Python service. The Python service is stateless with respect to financial records; its Chroma vector index lives in memory. See [Architecture](docs/ARCHITECTURE.md) for component, transaction, schema, and deployment details.

## Current capabilities

- Email/password registration and login with BCrypt password hashing and JWT-protected account endpoints.
- Automatic provisioning of a **$10,000.00 virtual cash balance** and an empty paper portfolio for each new backend account.
- Dashboard with total value, cash, unrealized P&L, and return cards; candlestick/area historical chart; instrument search; latest price; portfolio table; transaction audit list.
- Paper `BUY` and `SELL` orders for valid symbols, priced from the backend's latest fetched quote, with insufficient-funds and insufficient-shares checks.
- Transactional trade safety: database row locking, lock timeouts, numeric/database constraints, optional `Idempotency-Key` replay/conflict handling, and frontend pending-order recovery guards.
- AI Signal Intelligence card showing `BUY`, `SELL`, or `HOLD`, model confidence, reasoning, and the price used.
- Explicit `LIVE` and `SANDBOX` environments, with confirmation dialogs, forced sign-out on mode changes, cross-tab coordination where the Web Locks API is available, and no automatic downgrade to sandbox after an unknown trade outcome.
- Responsive layout with mobile navigation drawer, focus handling, live-region mode announcements, and reduced-motion CSS support.

Current boundaries: one active symbol is analyzed/executed in the dashboard at a time, only market-style buy/sell paper orders exist, and the schema tables for watchlists and AI signals are not yet wired to APIs or UI. See [Project Status](docs/PROJECT_STATUS.md) for completed, partially verified, and future work.

## Quick start (Docker Compose)

Prerequisites: Docker Desktop (or Docker Engine with Compose), plus a Groq API key for the Python signal service.

1. Create `backend-python/.env` (never commit it):

   ```dotenv
   GROQ_API_KEY=<your-groq-api-key>
   GROQ_MODEL=openai/gpt-oss-20b
   ```

2. Start the stack from the repository root:

   ```bash
   docker compose up --build
   ```

3. Open the frontend at [http://localhost:5173](http://localhost:5173). The Java API is at [http://localhost:8080/api](http://localhost:8080/api), the Python service is at [http://localhost:8000](http://localhost:8000), and PostgreSQL is at `localhost:5432`.

The checked-in Compose file contains local-development fallback database credentials and does not pass a `JWT_SECRET` to the Java service. Treat it as a local-only setup and override credentials for any shared environment. See [Setup](docs/SETUP.md) for local (non-Docker) development, environment variables, and verification steps, and [Security](docs/SECURITY.md) for credential handling.

## Verify the project

Run from the repository root where noted:

```bash
cd frontend
npm test
npm run build
npm run lint

cd ../backend-java
mvn test
mvn -Dtest='*IT' test   # requires a running Docker daemon
```

Current observed results are recorded in [Testing](docs/TESTING.md):

- Frontend `npm test`: **48 passed, 0 failed**.
- Frontend `npm run build`: **passed** (Vite emitted a large-chunk warning).
- Frontend `npm run lint`: **fails before linting** because of a pre-existing ESLint flat-config error in `frontend/eslint.config.js:13`.
- Java `mvn test`: **48 passed, 0 failed, 0 errors, 0 skipped**.
- Java `mvn -Dtest='*IT' test`: **14 passed, 0 failed, 0 errors, 0 skipped** using PostgreSQL 15 via Testcontainers and Docker.
- Python: no automated test suite exists in the repository.

## Documentation

| Document | What it covers |
| --- | --- |
| [Architecture](docs/ARCHITECTURE.md) | System components, request and trade flows, transaction/locking design, database schema, frontend state model, deployment topology |
| [Features](docs/FEATURES.md) | Implemented user-facing capabilities, LIVE vs SANDBOX behavior, safety UX, accessibility, and current non-features |
| [API](docs/API.md) | Java gateway and Python service endpoints, payloads, status codes, error contracts, idempotency rules |
| [Setup](docs/SETUP.md) | Docker Compose and local development setup, environment variables, verification, troubleshooting |
| [Security](docs/SECURITY.md) | Secret audit verdict, implemented controls, development defaults, residual risks, hardening recommendations |
| [Testing](docs/TESTING.md) | Test suites, exact commands and observed results, coverage limits, lint failure details, verification gaps |
| [Project Status](docs/PROJECT_STATUS.md) | Completed and verified work, partially verified areas, known issues, future improvements including multi-stock support |
| [Documentation Index](docs/README.md) | Index of these current guides plus older/supplementary project documents |

## Repository layout

```text
.
├── backend-java/       Spring Boot gateway, Flyway migrations, unit and Testcontainers integration tests
├── backend-python/     FastAPI market/signal service and RAG helpers
├── frontend/           React/Vite application, API client, tests, Dockerfile/nginx config
├── docs/               Current guides, historical notes, and phase reports
├── docker-compose.yml  Local four-service stack
└── .gitignore
```

## License and use

No license file is present in the repository. Use and distribution terms are not otherwise specified by the project files. ApexTrade AI is intended for educational and development use as a paper-trading simulator.
