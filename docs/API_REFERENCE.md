# ApexTrade AI - API Reference

The frontend calls Java as the public application API. Java proxies market-data requests to Python and owns paper-trading state.

## Java Market API

### `GET /api/market/price/{symbol}`

Proxies a real or delayed market-data lookup to the Python service.

Example response:

```json
{
  "symbol": "AAPL",
  "price": 189.24,
  "currency": "USD"
}
```

This endpoint provides market data only. It does not execute a trade.

## Java Trade API

### `POST /api/trade/buy`

Buys a virtual position using the authenticated user's simulated wallet.

Request:

```json
{
  "symbol": "AAPL",
  "quantity": 1.25
}
```

The quantity is required, positive, at most `1,000,000.0000`, and scale at most 4 decimal places. The symbol is trimmed, converted to uppercase, and restricted to 1–10 letters.

A successful response includes:

- `symbol`
- `quantity`
- `price`
- `totalCost`
- `remainingBalance`

### `POST /api/trade/sell`

Sells from a virtual position using the authenticated user's portfolio.

Request:

```json
{
  "symbol": "AAPL",
  "quantity": 1.25
}
```

A successful response includes:

- `symbol`
- `quantity`
- `price`
- `totalProceeds`
- `remainingBalance`

A full sell removes the position row instead of storing zero quantity.

### Idempotency (`Idempotency-Key`)

Both trade endpoints accept an optional `Idempotency-Key` request header.

- Format: 1–100 characters matching `^[A-Za-z0-9._~-]+$`.
- Scope: per authenticated user. The same key used by two users is independent.
- A key identifies one logical trade request: method (BUY/SELL), normalized symbol, and quantity.
- Only successful (`200`) responses are stored. A failed trade rolls back and leaves the key retryable.
- Repeating a request with the same key and the same payload replays the stored response without fetching a new price or mutating state.
- Replaying a request adds the response header `Idempotency-Replayed: true`. The response body is byte-identical to the original.
- Reusing a key with a different operation, symbol, or quantity returns `409 IDEMPOTENCY_CONFLICT`.
- A replayed `remainingBalance` is the balance at the time of the original trade, not the current balance. Clients should refetch the portfolio after any successful response.
- Rows are retained for 7 days. Automated cleanup is not implemented; clients must not reuse a key after that window.

When the header is absent, no deduplication is performed and a retry can execute twice.

## Python API

### `GET /price/{symbol}`

Returns a market price from the Python market-data service.

Example response:

```json
{
  "symbol": "AAPL",
  "price": 189.24,
  "currency": "USD"
}
```

Java validates the received price before using it in a trade.

## P0-2 Error Envelope

Trade and validation errors use JSON with these fields:

```json
{
  "timestamp": "2026-11-21T12:00:00Z",
  "status": 400,
  "code": "INVALID_QUANTITY",
  "message": "Quantity must be greater than zero",
  "path": "/api/trade/buy",
  "fieldErrors": {}
}
```

`fieldErrors` may contain field-specific validation messages for DTO validation failures.

### Implemented Trade Codes

| Code | Status | Meaning |
|------|--------|---------|
| `VALIDATION_ERROR` | 400 | Jakarta Bean Validation failed |
| `MALFORMED_REQUEST` | 400 | JSON could not be read |
| `INVALID_SYMBOL` | 400 | Symbol missing or outside the accepted pattern |
| `INVALID_QUANTITY` | 400 | Quantity null, non-positive, too precise, or too large |
| `INSUFFICIENT_FUNDS` | 400 | Virtual wallet cash is lower than total cost |
| `INSUFFICIENT_SHARES` | 400 | Virtual position is lower than sell quantity |
| `POSITION_NOT_FOUND` | 400 | Wallet, portfolio, or position is missing |
| `UPSTREAM_INVALID_PRICE` | 503 | Market price missing, malformed, zero, negative, or oversized |
| `UPSTREAM_UNAVAILABLE` | 503 | Python market-data call failed |
| `DATA_INTEGRITY_VIOLATION` | 409 | A database constraint or integrity rule rejected a write |
| `INTERNAL_ERROR` | 500 | Unexpected server-side failure |
| `INVALID_IDEMPOTENCY_KEY` | 400 | `Idempotency-Key` blank, oversized, invalid characters, or sent more than once |
| `IDEMPOTENCY_CONFLICT` | 409 | Same key reused with a different payload, or an incomplete stored row |
| `TRADE_CONFLICT` | 409 | Lock timeout, deadlock, or lock-wait cancellation while serializing a trade |

P0-2 does not change authentication error behavior or global Jackson unknown-field behavior.

## Runtime Notes

- Prices are validated as positive `BigDecimal` values and normalized to scale 2 for trades.
- The application startup guard requires `TRADING_MODE=PAPER` or its default.
- Trades for one user are serialized with a pessimistic lock on that user's portfolio row. Lock waits are bounded at 3 seconds and map to `409 TRADE_CONFLICT`.
- Outbound market-data calls use a shared HTTP client with 2-second connect and 10-second read timeouts.
- The documented error mappings are source-implemented; live HTTP integration results are recorded in `docs/phases/P0-3_CONCURRENCY_SAFETY.md`.
