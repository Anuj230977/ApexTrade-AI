# ApexTrade AI - Database Design Guide

## Purpose

PostgreSQL is the system of record for virtual financial state: wallet cash, portfolios, positions, and immutable transaction history.

ApexTrade AI is a paper-trading system. PostgreSQL state represents simulated money and holdings only. It does not represent real brokerage accounts or executed live-market orders.

## Why PostgreSQL and Flyway

PostgreSQL supports ACID transactions, constraints, and exact decimal storage.

Flyway manages versioned SQL migrations under `backend-java/src/main/resources/db/migration/`. Never edit an applied migration. Make a new Flyway version for schema changes.

Migrations V1–V9 were applied successfully against PostgreSQL 15.20 in Testcontainers on 2026-11-23. Constraint enforcement for V9 is covered by integration tests; V8 enforcement is not separately exercised beyond migration application.

## Table Relationships

```mermaid
flowchart TD
    U[users] --> W[wallets]
    U --> P[portfolios]
    P --> POS[positions]
    U --> T[transactions]
    U --> WATCH[watchlists]
    U --> IDEM[trade_idempotency]
    AI[ai_signals] -->|standalone| AI
```

- `users` → `wallets`: one-to-one
- `users` → `portfolios`: one-to-one
- `portfolios` → `positions`: one-to-many
- `users` → `transactions`: one-to-many
- `users` → `watchlists`: one-to-many
- `users` → `trade_idempotency`: one-to-many
- `ai_signals`: standalone AI recommendation history

## Financial Tables

### wallets

- One wallet per user.
- `cash_balance` uses `DECIMAL(15,2)`.
- The normal virtual starting cash is $10,000.
- P0-2 adds a non-negative CHECK constraint.

### portfolios

- One portfolio per user.
- `total_value` uses `DECIMAL(15,2)`.
- `total_return_percent` uses `DECIMAL(10,2)`.

### positions

- One position per portfolio and normalized symbol.
- `quantity` uses `DECIMAL(15,4)`.
- `average_cost` uses `DECIMAL(15,2)`.
- P0-2 adds a positive-quantity CHECK constraint.
- A full sell deletes the position rather than storing quantity zero.

### transactions

- Stores BUY and SELL history.
- `quantity` uses `DECIMAL(15,4)`.
- `price` and `total_amount` use `DECIMAL(15,2)`.
- Transaction rows should be treated as the trade audit history.

### trade_idempotency

- One row per `(user_id, idempotency_key)` pair; the unique constraint is the deduplication arbiter.
- `request_hash` is a SHA-256 hex digest of the operation, normalized symbol, and quantity.
- `operation` is `BUY` or `SELL`.
- `response_status` and `response_body` are nullable as a pair: a claim row is inserted before the response exists, and both are populated before commit. `response_body` is `TEXT` so replay bytes are preserved exactly.
- Only successful `200` responses are stored. Failed trades roll back, including the claim row.
- Rows are retained for 7 days; automated cleanup is deferred.
- Deleting a user cascades to that user's idempotency rows.

## P0-3 Migration V9

Implemented migration:

`backend-java/src/main/resources/db/migration/V9__add_trade_idempotency.sql`

```sql
CREATE TABLE trade_idempotency (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    idempotency_key VARCHAR(100) NOT NULL,
    request_hash VARCHAR(64) NOT NULL,
    operation VARCHAR(4) NOT NULL,
    response_status INTEGER,
    response_body TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_trade_idem_user
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT uq_trade_idem_user_key
        UNIQUE (user_id, idempotency_key),
    CONSTRAINT chk_trade_idem_key_format
        CHECK (idempotency_key ~ '^[A-Za-z0-9._~-]{1,100}$'),
    CONSTRAINT chk_trade_idem_hash_format
        CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT chk_trade_idem_operation
        CHECK (operation IN ('BUY', 'SELL')),
    CONSTRAINT chk_trade_idem_response_pair
        CHECK ((response_status IS NULL) = (response_body IS NULL)),
    CONSTRAINT chk_trade_idem_response_status
        CHECK (response_status IS NULL OR response_status = 200)
);

CREATE INDEX idx_trade_idem_created_at ON trade_idempotency (created_at);
```

## P0-2 Migration V8

Implemented migration:

`backend-java/src/main/resources/db/migration/V8__add_trade_constraints.sql`

```sql
ALTER TABLE wallets
    ADD CONSTRAINT chk_wallets_cash_balance_non_negative
    CHECK (cash_balance >= 0) NOT VALID;

ALTER TABLE positions
    ADD CONSTRAINT chk_positions_quantity_positive
    CHECK (quantity > 0) NOT VALID;
```

`NOT VALID` permits existing database rows to remain without blocking migration application. Future inserts and updates are still constrained. It does not validate or clean existing rows.

### V8 Status

- **Implemented:** yes.
- **Executed against PostgreSQL:** yes, as part of the V1–V9 Testcontainers run on PostgreSQL 15.20.
- **Database constraint test passed:** V9 constraints are exercised by integration tests; V8 constraint enforcement is not separately tested.
- **Legacy-row cleanup:** deferred.

The `NOT VALID` constraints still apply to new inserts and updates. Do not claim legacy-row validation until a cleanup and explicit validation run occur.

## Precision and Comparisons

Use `BigDecimal` for money and quantities. Java code must not use `double` or `float` for financial arithmetic.

Use `compareTo(...)` instead of `equals(...)` when comparing scale-sensitive `BigDecimal` values.

Recommended P0-2 limits:

- Quantity: greater than zero, scale at most 4, maximum `1,000,000.0000`.
- Market price: greater than zero, maximum `1,000,000.00`, normalized to scale 2.
- Symbol: trimmed, uppercase, and matched against `^[A-Z]{1,10}$`.

## Transaction Safety

Trades execute inside a single database transaction, so wallet, position, transaction, and idempotency changes roll back together when an exception occurs.

P0-3 adds:

- A pessimistic `SELECT ... FOR UPDATE` lock on the authenticated user's portfolio row. It serializes all trade mutations for that user. Wallet and position locks are not used because the portfolio row is the per-user anchor.
- A transaction-local `lock_timeout` of 3 seconds, so lock waits are bounded and map to `409 TRADE_CONFLICT`.
- Price fetching before the write transaction starts, so no JDBC connection is held during outbound HTTP.
- Idempotency claim and replay, as described above.
- Response serialization inside the transaction, so a serialization failure rolls back the trade.

Invariant: any future writer that mutates a user's wallet, positions, or trade transactions must first acquire that user's portfolio row with `PESSIMISTIC_WRITE`. If wallet or position locks are ever added, acquire them in the order `portfolio -> wallet -> position`.

`@Transactional` alone does not provide cross-request serialization or deduplication; the lock and idempotency row provide those guarantees.

## FOREIGN KEYS and ON DELETE

Foreign keys prevent orphaned rows. Existing cascade rules apply, for example:

- Deleting a user cascades to its wallet and portfolio in the current schema.
- Deleting a portfolio cascades to its positions.

See migrations V1–V7 for the exact applied foreign-key definitions and cascade rules.

## UUIDs

ApexTrade uses UUID primary keys for unpredictability and safe application-level identity. UUID does not replace authentication or authorization checks.

## Deferred Database Checks

- Flyway V8 execution and constraint validation against a live database.
- Legacy dirty-row repair and constraint validation.
- Automated retention cleanup for `trade_idempotency`.
- Concurrency and idempotency behavior is covered by Testcontainers PostgreSQL 15 integration tests; results are recorded in `docs/phases/P0-3_CONCURRENCY_SAFETY.md`.
