# API Reference

ApexTrade AI exposes two HTTP APIs:

- **Java gateway (primary):** `http://localhost:8080/api` when running locally or via Docker Compose. The React frontend calls only this API.
- **Python market/signal service (internal):** `http://localhost:8000` when running locally or via Docker Compose. It is called by the Java gateway. Port 8000 is published by the checked-in Compose file, but the service has no authentication and is not intended for direct browser use.

All trading is simulated. There is no endpoint for real brokerage execution.

## Conventions

- Request and response bodies are JSON unless noted; send `Content-Type: application/json`.
- Protected Java endpoints require `Authorization: Bearer <jwt-token>`. The Java security filter validates the token and scopes data access to the authenticated user ID.
- Trade endpoints optionally accept a single `Idempotency-Key` header containing 1-100 characters from `A-Z`, `a-z`, `0-9`, `.`, `_`, `~`, or `-`.
- The Java gateway's structured errors use:

  ```json
  {
    "timestamp": "2026-12-19T12:00:00Z",
    "status": 400,
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "path": "/api/trade/buy",
    "fieldErrors": {
      "quantity": "quantity must be greater than 0"
    }
  }
  ```

  `fieldErrors` is an empty object when not applicable. The exception is auth controller errors (`/api/auth/register` and `/api/auth/login`), which return `{ "error": "..." }` as shown below, and Spring Security rejections for missing/invalid tokens (no JSON error contract is implemented in the filter chain).
- Monetary values and quantities are decimal JSON numbers; backend calculations use `BigDecimal` with rounding rules described per endpoint.

## Endpoint index

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register` | Public | Create a backend paper-trading account |
| `POST` | `/api/auth/login` | Public | Exchange email/password for a JWT |
| `GET` | `/api/market/price/{symbol}` | Public | Latest market price via Python service |
| `GET` | `/api/market/history/{symbol}` | Public | Historical OHLCV bars via Python service |
| `GET` | `/api/market/signal/{symbol}` | Public | AI signal via Python service |
| `GET` | `/api/user/profile` | Bearer JWT | Current user's profile |
| `GET` | `/api/wallet/balance` | Bearer JWT | Current user's virtual cash balance |
| `GET` | `/api/portfolio` | Bearer JWT | Positions, current valuation, and return |
| `GET` | `/api/transactions` | Bearer JWT | Newest-first transaction history |
| `POST` | `/api/trade/buy` | Bearer JWT | Execute a simulated buy |
| `POST` | `/api/trade/sell` | Bearer JWT | Execute a simulated sell |

Java security permits `/api/auth/**`, `/api/market/**`, `OPTIONS /**`, and `/error`; all other endpoints require authentication. Invalid/expired/missing tokens are rejected by Spring Security. The default token lifetime is 24 hours (`jwt.expiration=86400000` ms in `application.properties`).

## Authentication

### `POST /api/auth/register`

Creates a user and, in the same transaction, a wallet with $10,000.00 virtual cash and a portfolio with total value $10,000.00. The password is BCrypt-hashed.

**Request**

```json
{
  "username": "demo_trader",
  "email": "demo@example.com",
  "password": "<choose-a-strong-password>"
}
```

**Responses**

- `201 Created`

  ```json
  {
    "message": "User created successfully",
    "userId": "00000000-0000-0000-0000-000000000000",
    "username": "demo_trader",
    "walletBalance": 10000
  }
  ```

- `400 Bad Request` when the email or username is already registered, or when a persistence/runtime failure is caught by the controller:

  ```json
  { "error": "Email already registered" }
  ```

  Possible messages include `Email already registered` and `Username already taken`. Malformed JSON is handled by the global exception handler as `MALFORMED_REQUEST` (400). The controller does not apply Bean Validation annotations to these fields; callers should send non-empty values and a valid email format for predictable behavior.

### `POST /api/auth/login`

**Request**

```json
{
  "email": "demo@example.com",
  "password": "<your-password>"
}
```

**Responses**

- `200 OK`

  ```json
  {
    "token": "<jwt-token>",
    "userId": "00000000-0000-0000-0000-000000000000",
    "username": "demo_trader"
  }
  ```

- `401 Unauthorized` for an unknown email or wrong password:

  ```json
  { "error": "Invalid email or password" }
  ```

## Market data and AI signals

These public endpoints proxy the Python service. Symbols are normalized/validated as 1-10 uppercase ASCII letters on the Python side; the Java gateway passes the path segment through. The frontend uses uppercase symbols.

### `GET /api/market/price/{symbol}`

**Example:** `GET /api/market/price/AAPL`

**200 OK**

```json
{
  "symbol": "AAPL",
  "price": 184.25,
  "currency": "USD"
}
```

The Python service fetches the latest daily close from the last five daily bars via `yfinance` and rounds to two decimals. Gateway failures are mapped to the structured error format (see [Error codes](#market-gateway-error-mapping) below).

### `GET /api/market/history/{symbol}`

**Query parameters**

| Name | Default | Allowed values |
| --- | --- | --- |
| `period` | `1mo` | `1d`, `5d`, `1mo`, `3mo`, `6mo`, `1y`, `2y`, `5y` |
| `interval` | `1d` | `1m`, `5m`, `15m`, `30m`, `1h`, `1d`, `1wk`, `1mo` |

**Example:** `GET /api/market/history/AAPL?period=1mo&interval=1d`

**200 OK**

```json
{
  "symbol": "AAPL",
  "period": "1mo",
  "interval": "1d",
  "data": [
    {
      "date": "2026-11-20 00:00:00",
      "open": 180.10,
      "high": 182.40,
      "low": 179.50,
      "close": 181.75,
      "volume": 51234000
    }
  ]
}
```

Python errors: `400` for an invalid symbol/period/interval, `404` when no history is returned, and `503` when the upstream fetch fails. Java translates upstream failures as described below.

### `GET /api/market/signal/{symbol}`

**Example:** `GET /api/market/signal/AAPL`

**200 OK**

```json
{
  "symbol": "AAPL",
  "signal": "BUY",
  "confidence": "MEDIUM",
  "reasoning": "Short model explanation based on the supplied price and news excerpts.",
  "price": 184.25
}
```

- `signal` is validated by Python to be `BUY`, `SELL`, or `HOLD`; an unparseable/empty model response becomes an error rather than a fabricated signal.
- `confidence` is whatever uppercase value the model returned for the `CONFIDENCE` line (prompt requests `HIGH`, `MEDIUM`, or `LOW`). The frontend can also display numeric confidence.
- `reasoning` is the model's `REASONING` text.
- Requires the Python process to have a valid `GROQ_API_KEY` and outbound access to Yahoo Finance RSS, Chroma's embedding model dependencies, and Groq. News is stored in an in-memory Chroma collection per symbol and is lost on process restart.

Python error mapping in `signal_generator.py`:

| Condition | Python HTTP status | Code/message behavior |
| --- | --- | --- |
| Groq timeout/read/connect timeout | `504` | `SIGNAL_GENERATION_FAILED`, safe message |
| Groq authentication/permission failure, missing model, unavailable service | `503` | `SIGNAL_GENERATION_FAILED`, safe message |
| Groq rate limit | `429` | `SIGNAL_GENERATION_FAILED`, safe message |
| Groq 5xx, connection error, unexpected provider error, empty/unparseable model output | `502` | `SIGNAL_GENERATION_FAILED`, safe message |
| Other news/RAG/pipeline failure | `503` | `SIGNAL_PIPELINE_FAILED` with `"Signal pipeline failed at <ExceptionType>"` |

The Python detail object has the shape `{ "detail": { "code": "...", "message": "..." } }`. Provider payloads and credentials are not included in these messages.

### Market gateway error mapping

The Java `MarketController` converts Python failures into its standard `ErrorResponse`:

- Connection failure/timeout reaching Python (`ResourceAccessException`) -> `503 MARKET_SERVICE_UNAVAILABLE` with message `Market data service is unreachable`.
- Python `504` -> Java `504`.
- Other Python `4xx` -> same HTTP status.
- Other Python `5xx` (for example `502`, `503`) -> Java `502`.
- Upstream `detail` object `code`/`message` values are preserved when present; otherwise the fallback code is `MARKET_DATA_UNAVAILABLE` for price/history and `SIGNAL_GENERATION_FAILED` for signals. A string `detail` becomes the error message; if unavailable, the message defaults to `Market data service is unavailable`.

## Authenticated account data

### `GET /api/user/profile`

Requires `Authorization: Bearer <jwt-token>`.

**200 OK**

```json
{
  "username": "demo_trader",
  "email": "demo@example.com",
  "role": "TRADER",
  "createdAt": "2026-12-19T12:00:00"
}
```

### `GET /api/wallet/balance`

**200 OK**

```json
{
  "userId": "00000000-0000-0000-0000-000000000000",
  "balance": 9631.50
}
```

### `GET /api/portfolio`

Values are computed on each request. For every non-zero position, the service fetches a fresh price from Python, calculates market value and unrealized P&L, adds the virtual cash balance to obtain total value, and calculates return relative to the fixed $10,000.00 starting value.

**200 OK**

```json
{
  "positions": [
    {
      "symbol": "AAPL",
      "quantity": 2.0000,
      "averageCost": 184.25,
      "currentPrice": 185.10,
      "marketValue": 370.20,
      "unrealizedPnL": 1.70
    }
  ],
  "cashBalance": 9631.50,
  "totalValue": 10001.70,
  "totalReturnPercent": 0.02
}
```

Failure to reach Python while valuing a position returns `503 UPSTREAM_UNAVAILABLE` (or `503 UPSTREAM_INVALID_PRICE` if the returned price fails validation).

### `GET /api/transactions`

Returns the authenticated user's transactions ordered newest first.

**200 OK**

```json
[
  {
    "id": "00000000-0000-0000-0000-000000000000",
    "symbol": "AAPL",
    "type": "BUY",
    "quantity": 2.0000,
    "price": 184.25,
    "totalAmount": 368.50,
    "createdAt": "2026-12-19T12:05:00"
  }
]
```

`type` is the stored `BUY` or `SELL` transaction type.

## Trades and idempotency

### `POST /api/trade/buy` and `POST /api/trade/sell`

Requires `Authorization: Bearer <jwt-token>`.

**Headers**

| Header | Required | Rules |
| --- | --- | --- |
| `Content-Type` | Yes | `application/json` |
| `Authorization` | Yes | `Bearer <jwt-token>` |
| `Idempotency-Key` | No | Single header value; 1-100 characters matching `^[A-Za-z0-9._~-]{1,100}$` |

**Request body**

```json
{
  "symbol": "aapl",
  "quantity": 2
}
```

Validation and normalization:

- `symbol`: trimmed/uppercased; must match `^[A-Z]{1,10}$`. Invalid values return `400 INVALID_SYMBOL`.
- `quantity`: required, greater than 0, at most `1000000.0000`, with at most 4 fractional digits. Invalid values return `400 VALIDATION_ERROR` (Bean Validation) or `400 INVALID_QUANTITY` (service rule).
- Price is fetched by the Java gateway from Python before entering the database transaction and must be greater than 0 and at most `1000000.00`; it is rounded to 2 decimals (`HALF_UP`). Invalid/unavailable prices return `503 UPSTREAM_INVALID_PRICE` or `503 UPSTREAM_UNAVAILABLE`.
- If `Idempotency-Key` is supplied more than once in the request headers, the controller returns `400 INVALID_IDEMPOTENCY_KEY` (`Idempotency-Key must be sent at most once`). A malformed key returns `400 INVALID_IDEMPOTENCY_KEY`.

**Buy success (`200 OK`)**

```json
{
  "symbol": "AAPL",
  "quantity": 2,
  "price": 184.25,
  "totalCost": 368.50,
  "remainingBalance": 9631.50
}
```

Buy behavior: requires a portfolio, wallet, and sufficient virtual cash (`400 INSUFFICIENT_FUNDS` otherwise). Adds to an existing position or creates one; computes weighted average cost (2-decimal `HALF_UP` on weighted average); subtracts total cost from wallet cash; appends a `BUY` transaction.

**Sell success (`200 OK`)**

```json
{
  "symbol": "AAPL",
  "quantity": 2,
  "price": 184.25,
  "totalProceeds": 368.50,
  "remainingBalance": 10000.00
}
```

Sell behavior: requires an existing position for the user's portfolio with sufficient quantity (`400 INSUFFICIENT_SHARES` otherwise); removes the position row when the resulting quantity is zero; adds proceeds to wallet cash; appends a `SELL` transaction.

**Idempotency semantics**

- With a key, the backend computes a canonical SHA-256 hash over version tag, operation (`BUY`/`SELL`), normalized symbol, and quantity with trailing zeros stripped (`2` and `2.0000` hash identically).
- The first completed request stores the 200 response in `trade_idempotency`. Repeating the same operation/order payload with the same key and user returns the stored body with `200 OK` and response header `Idempotency-Replayed: true`.
- Reusing the same key for a different operation, symbol, or quantity returns `409 IDEMPOTENCY_CONFLICT` without mutating state. A key is scoped per user.
- If a trade fails and rolls back, its claim is rolled back as well, so the same key can be retried.
- A request without a key is not deduplicated and executes each time it passes validation.
- Trade transaction details are in [Architecture](ARCHITECTURE.md#3-trade-execution-and-concurrency-design).

## Error codes (Java gateway)

Trade/service errors use the structured schema shown in [Conventions](#conventions).

| HTTP status | Code | Typical source / meaning |
| --- | --- | --- |
| `400` | `VALIDATION_ERROR` | Bean Validation failed on request body; `fieldErrors` lists field messages |
| `400` | `MALFORMED_REQUEST` | Body is missing/unreadable/invalid JSON |
| `400` | `INVALID_SYMBOL` | Symbol failed 1-10 uppercase-letter rule after normalization |
| `400` | `INVALID_QUANTITY` | Quantity is zero/negative, has more than 4 decimals, or exceeds maximum |
| `400` | `INVALID_IDEMPOTENCY_KEY` | Blank/malformed key or multiple `Idempotency-Key` headers |
| `400` | `INSUFFICIENT_FUNDS` | Buy cost exceeds virtual wallet cash |
| `400` | `INSUFFICIENT_SHARES` | Sell quantity exceeds owned position quantity |
| `400` | `POSITION_NOT_FOUND` | Portfolio, wallet, or sell position missing for the authenticated user |
| `409` | `IDEMPOTENCY_CONFLICT` | Key already used with different operation/symbol/quantity or incomplete stored response |
| `409` | `TRADE_CONFLICT` | Pessimistic lock failure, deadlock, or query/lock timeout while another trade holds a conflicting lock |
| `409` | `DATA_INTEGRITY_VIOLATION` | Database constraint/unique violation during trade persistence |
| `429` | `SIGNAL_GENERATION_FAILED` | Upstream Groq rate limit forwarded through the market proxy |
| `502` | `MARKET_DATA_UNAVAILABLE` / `SIGNAL_GENERATION_FAILED` / upstream code | Python 5xx failure (other than 504) or malformed upstream error translated by `MarketController` |
| `503` | `UPSTREAM_UNAVAILABLE` | Java could not reach Python while fetching price for trade/portfolio |
| `503` | `UPSTREAM_INVALID_PRICE` | Price missing, non-numeric, non-positive, or above allowed maximum |
| `503` | `MARKET_SERVICE_UNAVAILABLE` | Java could not reach Python for a market endpoint |
| `504` | upstream signal code (for example `SIGNAL_GENERATION_FAILED`) | Python signal timeout forwarded with status 504 |
| `500` | `INTERNAL_ERROR` | Unexpected error or failed serialization; message is generic |

Registration/login failures are the documented exception and return `{ "error": "..." }` with `400` (register) or `401` (login). Spring Security token rejections bypass the controller advice.

## Python service API (direct)

Base URL in Compose: `http://localhost:8000`. The Java gateway is the intended route for the frontend; direct calls skip the Java error/authorization layer.

| Method | Path | Success response | Notes |
| --- | --- | --- | --- |
| `GET` | `/health` | `{"status":"ok"}` | Container health check |
| `GET` | `/price/{symbol}` | `{"symbol":"AAPL","price":184.25,"currency":"USD"}` | 400 invalid symbol; 404 price not found; 503 market data failure |
| `GET` | `/history/{symbol}?period=...&interval=...` | `{"symbol", "period", "interval", "data":[...]}` | 400 invalid symbol/period/interval; 404 empty history; 503 fetch failure |
| `GET` | `/signal/{symbol}` | `{"symbol", "signal", "confidence", "reasoning", "price"}` | 400 invalid symbol; structured 429/502/503/504 signal errors described above |

FastAPI validation/error responses use `{ "detail": ... }`; string details are used for invalid inputs/not-found/fetch failures, while signal provider errors use `{ "detail": { "code": "...", "message": "..." } }`.

## Quick `curl` examples

```bash
# Public market data through Java
curl http://localhost:8080/api/market/price/AAPL
curl "http://localhost:8080/api/market/history/AAPL?period=1mo&interval=1d"

# Python health (direct)
curl http://localhost:8000/health

# Login and capture token (use your own test credentials)
curl -s -X POST http://localhost:8080/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"demo@example.com","password":"<your-password>"}'

# Authenticated paper buy with idempotency key
curl -s -X POST http://localhost:8080/api/trade/buy \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <jwt-token>" \
  -H "Idempotency-Key: 7c1d2e3f-4a5b-6c7d-8e9f-0a1b2c3d4e5f" \
  -d '{"symbol":"AAPL","quantity":1}'
```
