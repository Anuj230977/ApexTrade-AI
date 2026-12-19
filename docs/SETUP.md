# Setup Guide

This guide covers running ApexTrade AI locally with Docker Compose or with local toolchains. ApexTrade AI is a paper-trading simulator; never place real trading credentials or production secrets in this repository.

## 1. Prerequisites

| Tool | Recommended / container version | Used for |
| --- | --- | --- |
| Docker Desktop or Docker Engine + Compose | Current Docker with Compose v2 | One-command stack and Testcontainers integration tests |
| Java | 21 (project compiles with `--release 21`; Docker builder/runner use Temurin 21) | Spring Boot gateway |
| Maven | 3.9+ (Maven wrapper is not included) | Java build/tests/run |
| Node.js + npm | Node 20 (frontend Dockerfile uses `node:20-alpine`; local verification used Node 24.4.1) | Frontend dev server, build, tests |
| Python | 3.11 (Python Dockerfile uses `python:3.11-slim`) | FastAPI market/signal service without Docker |
| PostgreSQL | 15 | System of record; provided by Compose or local install |
| Groq API key | Required for AI signal generation | `GROQ_API_KEY` for the Python service |
| Modern browser | Must support the Web Locks API for safe cross-tab state transitions | Frontend UI |

An internet connection is needed for market/news data and Groq calls in LIVE mode. The Python container's build download/warmup also needs network access for dependencies and Chroma's embedding model.

## 2. Environment variables and configuration

Do not commit real secrets. Create local environment files only on your machine; `.gitignore` ignores `.env` and `.env.local`. The Compose stack explicitly expects `backend-python/.env` (ignored by Git).

### Python service (`backend-python/.env` for Compose or local env)

```dotenv
GROQ_API_KEY=<your-groq-api-key>
GROQ_MODEL=openai/gpt-oss-20b
```

- `GROQ_API_KEY`: Groq credential. The Python module constructs the Groq client at import time, so configure a valid key before starting the service.
- `GROQ_MODEL`: optional model ID; defaults to `openai/gpt-oss-20b`.
- `python-dotenv` loads `.env` when the app starts. For local `uvicorn`, run from `backend-python/` so the file is found.

### Java gateway

`backend-java/src/main/resources/application.properties` reads the following environment variables (defaults shown as behavior; no secret values are reproduced here):

| Variable | Default / behavior | Notes |
| --- | --- | --- |
| `DB_URL` | Local PostgreSQL JDBC URL for database `apextrade` | Override for your database host/name |
| `DB_USER` | Local dev username | Override for your database user |
| `DB_PASS` | Development fallback password exists in source | Override with a strong local password; never rely on the fallback outside local development |
| `JWT_SECRET` | Development fallback signing secret exists in source | Override with a strong random secret of at least 32 bytes (256 bits) for HS256 |
| `PYTHON_SERVICE_URL` | `http://localhost:8000` | In Compose, set to `http://python-service:8000` |
| `TRADING_MODE` | `PAPER` | Startup guard rejects any value other than case-insensitive `PAPER` |
| `TRADE_HTTP_CONNECT_TIMEOUT_MS` | `2000` | RestTemplate connect timeout to Python |
| `TRADE_HTTP_READ_TIMEOUT_MS` | `10000` | RestTemplate read timeout to Python |
| `TRADE_LOCK_TIMEOUT` | `3s` | PostgreSQL local `lock_timeout` for trade transactions; accepts a timeout string such as `3s` |

Other fixed properties: `server.port=8080`, `spring.jpa.hibernate.ddl-auto=validate`, `spring.flyway.enabled=true`, transaction `trade.lock-timeout`, and JWT expiration `86400000` ms (24 hours).

### Compose-specific behavior

- `docker-compose.yml` starts `postgres`, `python-service`, `java-service`, and `frontend` on bridge network `trading-net`. PostgreSQL data is stored in named volume `postgres_data`.
- `python-service` loads `env_file: ./backend-python/.env`; create that file before running Compose.
- `java-service` receives `DB_URL`, `DB_USER`, `DB_PASS`, and `PYTHON_SERVICE_URL` in its Compose environment. The checked-in file currently contains development-only database fallbacks, and it does **not** pass `JWT_SECRET` to `java-service`. For local use this means the Java fallback secret is used unless you change the configuration; do not use this Compose file unchanged for shared or public deployment. See [Security](SECURITY.md).
- Host ports: frontend `5173 -> 80`, Java `8080 -> 8080`, Python `8000 -> 8000`, PostgreSQL `5432 -> 5432`.

## 3. Quick start with Docker Compose

1. Ensure Docker is running.
2. Create `backend-python/.env` with `GROQ_API_KEY` as shown above.
3. From the repository root, build and start:

   ```bash
   docker compose up --build
   ```

   The Java service waits for PostgreSQL's health check and for the Python service to start; Flyway applies V1-V9 migrations on Java startup. The Python image pre-downloads the Chroma embedding model at build time.

4. Open [http://localhost:5173](http://localhost:5173). The frontend calls `http://localhost:8080/api` from the browser, so port 8080 must be reachable on the host.
5. Check service health if needed:

   ```bash
   curl http://localhost:8000/health
   curl http://localhost:8080/api/market/price/AAPL
   ```

   The market endpoint depends on Yahoo Finance availability and can return an error if the upstream provider is unreachable.
6. Stop the stack with `Ctrl+C` or `docker compose down`. To remove the local PostgreSQL volume as well, use `docker compose down -v` (this deletes local database data).

Register a new account in the UI while in LIVE mode (or switch environment first). Each backend account receives $10,000.00 virtual cash. Use only test credentials; this is a paper-trading application.

## 4. Local development without the full stack

Run services in separate terminals in this order: PostgreSQL -> Python -> Java -> frontend.

### 4.1 PostgreSQL

Use a local PostgreSQL 15 instance or start only the Compose database. Note that Compose parses the full file, so create `backend-python/.env` first:

```bash
docker compose up -d postgres
```

If using your own PostgreSQL instance, create a database and user and provide the matching `DB_URL`, `DB_USER`, and `DB_PASS` to the Java service. Flyway creates and migrates the schema automatically; do not create application tables manually.

### 4.2 Python market/signal service

```bash
cd backend-python
python -m venv .venv
# Windows PowerShell: .venv\Scripts\Activate.ps1
# macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
```

Provide `GROQ_API_KEY` (and optionally `GROQ_MODEL`) in the process environment or `backend-python/.env`, then start:

```bash
uvicorn main:app --host 0.0.0.0 --port 8000
```

Verify with `curl http://localhost:8000/health`. The Dockerfile warms the embedding model during image build; a fresh local virtual environment may download it on first signal use.

### 4.3 Java gateway

Set the environment variables for your local database and services. Example for PowerShell:

```powershell
$env:DB_URL = "jdbc:postgresql://localhost:5432/apextrade"
$env:DB_USER = "apextrade_user"
$env:DB_PASS = "<local-database-password>"
$env:JWT_SECRET = "<long-random-secret-at-least-32-bytes>"
$env:PYTHON_SERVICE_URL = "http://localhost:8000"
$env:TRADING_MODE = "PAPER"
```

Then run:

```bash
cd backend-java
mvn spring-boot:run
```

or build and run the jar:

```bash
mvn clean package -DskipTests
java -jar target/apextrade-java-0.0.1-SNAPSHOT.jar
```

The application must log a successful startup; Flyway applies migrations and Hibernate validates the schema. `GET http://localhost:8080/api/market/price/AAPL` exercises the Java-to-Python path.

### 4.4 Frontend

```bash
cd frontend
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). The API base URL is currently hardcoded in `frontend/src/services/api.js` as `http://localhost:8080/api`; Vite environment variables do not override it. If your Java gateway runs on a different host/port, update that constant for local development. CORS allows only origins `http://localhost:5173` and `http://localhost:3000` on the Java service (and `http://localhost:5173` on the Python service).

## 5. Frontend and backend scripts

| Location | Command | Purpose |
| --- | --- | --- |
| `frontend/` | `npm run dev` | Vite dev server on port 5173 |
| `frontend/` | `npm run build` | Production build into ignored `frontend/dist/` |
| `frontend/` | `npm run preview` | Preview built frontend |
| `frontend/` | `npm test` | Run Node test runner suite (48 tests at this snapshot) |
| `frontend/` | `npm run lint` | ESLint (currently fails on pre-existing config; see [Testing](TESTING.md)) |
| `backend-java/` | `mvn test` | Unit tests (48 at this snapshot; Testcontainers `*IT` not included in default run) |
| `backend-java/` | `mvn -Dtest='*IT' test` | Integration tests using Docker/Testcontainers (14 at this snapshot) |
| `backend-java/` | `mvn clean package -DskipTests` | Build executable Spring Boot jar |
| `backend-python/` | `uvicorn main:app --host 0.0.0.0 --port 8000` | Run FastAPI service |

No Python automated test suite is present. See [Testing](TESTING.md) for observed results, coverage limits, and lint failure details.

## 6. Verification checklist

1. Python `GET /health` returns `{"status":"ok"}`.
2. Java `GET /api/market/price/AAPL` returns a price (or a structured upstream error if external providers are down).
3. Frontend loads at `http://localhost:5173`.
4. Register a new LIVE account, sign in, and confirm the dashboard shows the virtual balance and empty portfolio.
5. Search/select a symbol, load history, execute a small paper buy, and confirm the position and transaction appear.
6. If testing signals, confirm `GROQ_API_KEY` is set and the signal card either shows a supported signal or a structured error rather than fabricated output.

## 7. Troubleshooting

| Symptom | Likely cause / action |
| --- | --- |
| `env file ... backend-python/.env not found` from Compose | Create `backend-python/.env` (ignored by Git) with `GROQ_API_KEY`; see section 2 |
| Python service fails at startup/import | Missing or invalid `GROQ_API_KEY`; the Groq client is created at import time. Set it in the environment or `backend-python/.env` |
| Signal card shows an AI service error | Groq credential/rate limit/model/network issue, or Yahoo RSS/Chroma pipeline failure; price/history may still work. Check Python logs and the structured API message |
| Browser reports CORS error | Use `http://localhost:5173` (or `http://localhost:3000` for Java); allowed origins are hardcoded in `CorsConfig.java` and Python `main.py` |
| Mode switch/login/logout reports a coordination error | Browser lacks Web Locks API or lock acquisition failed/was busy; use a browser that supports `navigator.locks` and retry after in-flight requests finish |
| `mvn -Dtest='*IT' test` skips integration tests or fails to start Docker | Start Docker Desktop/daemon; integration tests use Testcontainers `postgres:15-alpine` |
| Java startup fails with migration/schema validation error | Database reachable but schema not migrated cleanly or database credentials point to an unexpected database; check Flyway logs and database connectivity |
| Java refuses to start with trading mode error | `TRADING_MODE` is not `PAPER`; set it to `PAPER` |
| `npm run lint` fails with `Cannot read properties of undefined (reading 'recommended')` | Pre-existing ESLint config issue at `frontend/eslint.config.js:13`; see [Testing](TESTING.md) |
| Frontend cannot reach backend | Ensure Java is listening on `localhost:8080`; the API base URL is hardcoded in `frontend/src/services/api.js`; check CORS origin |
| Port already in use | Stop the conflicting local service or adjust Compose/host port mappings and frontend API configuration together |
