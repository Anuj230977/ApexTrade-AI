# P0-3: Concurrency and Transaction Safety

**Status:** Implemented and verified on 2026-12-03. Unit tests: 48 passed. PostgreSQL 15 Testcontainers integration tests: 14 passed. Frontend production build passed. Authenticated browser verification completed for LIVE and SANDBOX, SPA deep links, idempotency replay, unknown-outcome retry, and chart rendering. Frontend lint remains blocked by a pre-existing ESLint configuration error unrelated to P0-3. See sections 19-21 for the final evidence.

**Baseline:** `development` at `70f7b8d` (P0-2 complete).

This plan replaces the earlier draft. It incorporates the independent review of 2026-11-22 and resolves the blocking findings: PostgreSQL aborted-transaction behavior, the ignored Hibernate lock-timeout hint, invalid derived repository method names, frontend sandbox fallback, and the V9 nullability problem.

Runtime behavior was verified against PostgreSQL 15 with Testcontainers. Results and environment notes are recorded in section 18.

---

## 1. Scope and non-goals

### In scope

- Bounded outbound HTTP timeouts and one shared `RestTemplate`.
- Price fetching outside database transactions.
- Per-user serialization of trade mutations with a pessimistic portfolio-row lock.
- Idempotency for `POST /api/trade/buy` and `POST /api/trade/sell`.
- Flyway V9 idempotency table.
- Correct lock-conflict and SQLState-to-HTTP mapping.
- Rollback on response-serialization failure.
- Frontend idempotency-key lifecycle and removal of sandbox fallback for trade POSTs.
- Unit tests plus PostgreSQL Testcontainers integration tests.

### Out of scope

- Live brokerage execution. PAPER mode remains enforced.
- Optimistic locking / `@Version`.
- Advisory locks.
- Persistent `IN_PROGRESS` idempotency state.
- Error-response replay.
- Automated retention scheduler.
- Portfolio price-call batching (N+1).
- Pre-existing security issues listed in section 13.

---

## 2. Key architectural decisions

### D1. Portfolio row is the only pessimistic lock

Use one lock: `portfolios` row for the authenticated user.

Rationale:

- `portfolios.user_id` is `UNIQUE NOT NULL` (V3), so there is exactly one anchor per user.
- The only writer of `wallets`, `positions`, and `transactions` is `TradeService` (verified; `AuthService` only creates wallet/portfolio at registration).
- Holding the portfolio lock serializes every trade for that user.
- Wallet and position row locks are redundant while the anchor is held. Adding them creates a second lock hierarchy that future writers can violate.
- `UNIQUE (portfolio_id, symbol)` on `positions` remains a database backstop for first-buy races.
- V8 checks remain backstops.

**Invariant to document in code:** any future writer that mutates a user's wallet, positions, or trade transactions must first acquire that user's portfolio row with `PESSIMISTIC_WRITE`. If wallet/position locks are ever added, the order is `portfolio -> wallet -> position`.

This decision is an approval item. The alternative (three locks) is not selected because it adds contention without adding protection for the current codebase.

### D2. Idempotency claim uses `INSERT ... ON CONFLICT DO NOTHING`

The claim is the first statement of the write transaction:

```sql
INSERT INTO trade_idempotency (user_id, idempotency_key, request_hash, operation)
VALUES (?, ?, ?, ?)
ON CONFLICT (user_id, idempotency_key) DO NOTHING
```

- Update count `1`: this request owns the claim and executes the trade.
- Update count `0`: another committed row exists. Read it in the same `READ COMMITTED` transaction and either replay or return `409 IDEMPOTENCY_CONFLICT`.
- A concurrent same-key insert blocks until the winner commits or rolls back. If the winner rolls back, the loser's insert succeeds. This avoids the PostgreSQL `25P02` aborted-transaction problem.
- No `REQUIRES_NEW`, no `IN_PROGRESS` state, no orphan cleanup.

### D3. Lock timeout is enforced with `SET LOCAL`, not a JPA hint

Hibernate's PostgreSQL dialect ignores arbitrary `jakarta.persistence.lock.timeout` values. At the start of the write transaction:

```sql
SELECT set_config('lock_timeout', '3s', true)
```

`set_config(..., true)` is transaction-local. The same transaction then performs the claim insert and the portfolio lock. Both waits are bounded.

### D4. Price fetch happens before the write transaction

`TradeService` is a non-transactional orchestrator. `TradeExecutionService` is the only `@Transactional` write boundary. The outbound price call occurs before entering it, so no pooled JDBC connection is held during HTTP.

### D5. OSIV is disabled

Set `spring.jpa.open-in-view=false`. The fast-path idempotency read occurs before the write transaction; with OSIV enabled, a managed entity could be cached and returned stale inside the transaction. All entities are flat UUID-field mappings with no lazy associations, so disabling OSIV is safe for this codebase.

### D6. Portfolio reads remain unchanged except for timeouts

`PortfolioService` keeps its current response shape and N+1 price calls. It only switches to the shared `RestTemplate` and maps upstream failures to the existing 503 codes.

---

## 3. Transaction and request flow

### BUY

```text
POST /api/trade/buy + optional Idempotency-Key
  |
  v
TradeController: Bean validation, duplicate-header check, user id from SecurityContext
  |
  v
TradeService (non-transactional)
  1. normalizeSymbol
  2. validateQuantity
  3. validateIdempotencyKey (absent allowed)
  4. compute request hash
  5. fast-path idempotency lookup (user-scoped)
       - found + hash/operation match + body present -> replay, no price fetch
       - found + mismatch/incomplete -> 409 IDEMPOTENCY_CONFLICT
  6. fetchPrice (outside any DB transaction)
       - on upstream failure, re-check idempotency and replay if a winner committed
  7. call TradeExecutionService.applyBuy(...)
  |
  v
TradeExecutionService (@Transactional, READ_COMMITTED, rollbackFor = Exception)
  1. SELECT set_config('lock_timeout', '3s', true)
  2. tryClaim ON CONFLICT DO NOTHING
       - 0 rows -> read row; replay or 409
       - 1 row -> continue
  3. lock portfolio row FOR UPDATE
  4. load wallet; check funds
  5. load position or create it with final values
  6. mutate wallet + position; save transaction
  7. serialize response with ObjectMapper
  8. update idempotency response_status/response_body (if key present)
  9. commit
```

### SELL

Same orchestration. The write transaction:

1. `set_config('lock_timeout', '3s', true)`
2. Claim insert / replay branch
3. Lock portfolio row
4. Load position; check shares
5. Load wallet
6. Delete or update position; credit wallet; save transaction
7. Serialize response
8. Update idempotency row
9. Commit

Sell keeps the P0-2 read order after the anchor: portfolio -> position -> shares -> wallet.

### Validation-order preservation

Validation order (P0-2 semantics preserved where possible, with portfolio-first lock added) for all reachable states:

- Orchestrator: symbol -> quantity -> idempotency key -> replay -> price.
- Buy transaction: portfolio anchor -> wallet -> funds -> position.
- Sell transaction: portfolio anchor -> position -> shares -> wallet.

**Documented deviation:** if an authenticated user's portfolio row is missing (an invariant violation not reachable through normal registration), the buy path returns `400 POSITION_NOT_FOUND` with the portfolio message before checking wallet/funds. Status and code are unchanged. This is an approval item.

---

## 4. Exact classes and methods

### Modified

| File | Change |
|------|--------|
| `backend-java/src/main/java/com/apextrade/config/AppConfig.java` | Build one `RestTemplate` with bounded connect/read timeouts from properties. |
| `backend-java/src/main/java/com/apextrade/service/TradeService.java` | Remove `@Transactional`; become orchestrator. Add 4-arg `buy`/`sell`; keep 3-arg overloads delegating with `null` key. Remove repository mutation logic. |
| `backend-java/src/main/java/com/apextrade/controller/TradeController.java` | Accept `Idempotency-Key` values; reject duplicates; call 4-arg methods; return `ResponseEntity<String>` with JSON content type and optional `Idempotency-Replayed` header. |
| `backend-java/src/main/java/com/apextrade/repository/PortfolioRepository.java` | Add explicit locked finder (see below). Keep `findByUserId` unlocked. |
| `backend-java/src/main/java/com/apextrade/service/PortfolioService.java` | Inject shared `RestTemplate`; remove `new RestTemplate()`; catch `RestClientException`; validate price with `TradeRules.validatePrice`. |
| `backend-java/src/main/java/com/apextrade/exception/GlobalExceptionHandler.java` | Map lock timeout/deadlock to `409 TRADE_CONFLICT`. Preserve existing mappings. |
| `backend-java/src/main/resources/application.properties` | Add OSIV, timeout, and lock-timeout properties. |
| `backend-java/pom.xml` | Add Testcontainers test dependencies. |
| `frontend/src/services/api.js` | Header pass-through; no sandbox fallback for trade POSTs; typed unknown-outcome error. |
| `frontend/src/components/TradingPanel.jsx` | Key lifecycle, synchronous double-submit guard, retry reuse, UUID fallback. |

### New

| File | Purpose |
|------|---------|
| `backend-java/src/main/java/com/apextrade/service/TradeExecutionService.java` | Transactional write boundary. |
| `backend-java/src/main/java/com/apextrade/validation/IdempotencyRules.java` | Key validation and canonical SHA-256 hash. |
| `backend-java/src/main/java/com/apextrade/entity/TradeIdempotency.java` | JPA mapping for V9. |
| `backend-java/src/main/java/com/apextrade/repository/TradeIdempotencyRepository.java` | User-scoped lookup, native claim insert, completion update. |
| `backend-java/src/main/java/com/apextrade/dto/TradeResult.java` | `record TradeResult(int status, String body, boolean replayed)`. |
| `backend-java/src/main/resources/db/migration/V9__add_trade_idempotency.sql` | Idempotency table. |

### Repository contract

```java
public interface PortfolioRepository extends JpaRepository<Portfolio, UUID> {
    Optional<Portfolio> findByUserId(UUID userId);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select p from Portfolio p where p.userId = :userId")
    Optional<Portfolio> lockByUserId(@Param("userId") UUID userId);
}
```

No `...ForUpdate` derived method names. No `@Lock` on the existing read finder.

```java
public interface TradeIdempotencyRepository extends JpaRepository<TradeIdempotency, UUID> {

    Optional<TradeIdempotency> findByUserIdAndIdempotencyKey(UUID userId, String idempotencyKey);

    @Modifying
    @Query(value = """
        INSERT INTO trade_idempotency (user_id, idempotency_key, request_hash, operation)
        VALUES (:userId, :key, :hash, :operation)
        ON CONFLICT (user_id, idempotency_key) DO NOTHING
        """, nativeQuery = true)
    int tryClaim(@Param("userId") UUID userId,
                 @Param("key") String key,
                 @Param("hash") String hash,
                 @Param("operation") String operation);

    @Modifying
    @Query("""
        update TradeIdempotency t
           set t.responseStatus = :status,
               t.responseBody = :body
         where t.userId = :userId
           and t.idempotencyKey = :key
        """)
    int complete(@Param("userId") UUID userId,
                 @Param("key") String key,
                 @Param("status") int status,
                 @Param("body") String body);
}
```

Every idempotency query includes `userId`. There is no lookup by key alone.

### `TradeExecutionService` contract

```java
@Transactional(isolation = Isolation.READ_COMMITTED, rollbackFor = Exception.class)
public TradeResult applyBuy(UUID userId, String symbol, BigDecimal quantity,
                            BigDecimal price, String idempotencyKey,
                            String requestHash);

@Transactional(isolation = Isolation.READ_COMMITTED, rollbackFor = Exception.class)
public TradeResult applySell(UUID userId, String symbol, BigDecimal quantity,
                             BigDecimal price, String idempotencyKey,
                             String requestHash);
```

First statement in each method: `SELECT set_config('lock_timeout', :timeout, true)`.

If `idempotencyKey == null`, skip the claim/replay/completion steps and execute the trade normally.

### `IdempotencyRules`

```java
static String validateKey(String key);                 // null allowed; invalid -> 400
static String canonicalHash(String operation, String normalizedSymbol, BigDecimal quantity);
```

- Key: 1-100 characters, `^[A-Za-z0-9._~-]+$`. Blank/whitespace/duplicate header -> `INVALID_IDEMPOTENCY_KEY`.
- Hash: SHA-256 over UTF-8 `"v1\n" + operation + "\n" + symbol + "\n" + quantity.stripTrailingZeros().toPlainString()`.
- Hash after symbol normalization and quantity validation.
- Lowercase hex, 64 characters.

### Controller response

```java
record TradeResult(int status, String body, boolean replayed)
```

- Success: `ResponseEntity.status(result.status()).contentType(APPLICATION_JSON).body(result.body())`.
- Replay: same body and status, plus `Idempotency-Replayed: true`.
- Errors remain `ErrorResponse` JSON via `GlobalExceptionHandler`.

---

## 5. V9 migration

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

Notes:

- `response_status` and `response_body` are nullable by design: the claim exists before the response is written. Both are populated before commit.
- `TEXT` preserves the exact JSON bytes for byte-identical replay. `JSONB` is intentionally not used.
- The JPA entity maps `response_body` with `@Column(columnDefinition = "TEXT")`.
- `created_at` is `NOT NULL` with a database default.
- The unique constraint is the idempotency arbiter.
- The index supports retention cleanup by age.
- V1-V8 are unchanged.

### Entity mapping

```java
@Entity
@Table(name = "trade_idempotency")
public class TradeIdempotency {
    @Id @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "user_id", nullable = false)
    private UUID userId;

    @Column(name = "idempotency_key", nullable = false, length = 100)
    private String idempotencyKey;

    @Column(name = "request_hash", nullable = false, length = 64)
    private String requestHash;

    @Column(nullable = false, length = 4)
    private String operation;

    @Column(name = "response_status")
    private Integer responseStatus;

    @Column(name = "response_body", columnDefinition = "TEXT")
    private String responseBody;

    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    @PrePersist
    void onCreate() {
        createdAt = LocalDateTime.now();
    }
}
```

The claim insert is native, so the entity is used for reads only. `created_at` is supplied by the database default on insert.

---

## 6. Idempotency lifecycle and replay semantics

```text
Header absent
  -> execute normally, no dedup, no row

Header present, invalid
  -> 400 INVALID_IDEMPOTENCY_KEY before price fetch

Fast-path row found
  -> hash/operation mismatch or incomplete row: 409 IDEMPOTENCY_CONFLICT
  -> match: replay stored 200 body, no price fetch, no mutation

Fast-path row not found
  -> fetch price
  -> claim insert
       -> claimed: lock, validate, mutate, serialize, complete, commit
       -> not claimed: read row
            -> match: replay
            -> mismatch/incomplete: 409
```

Rules:

- Only successful 200 responses are stored. Failed transactions roll back and remove the claim, so the same key can be retried.
- Replay returns the original body and status exactly; it does not refetch the price or revalidate funds.
- Replay includes `Idempotency-Replayed: true`. The body is not modified, preserving byte equality.
- `remainingBalance` in a replay is the historical balance at the original trade. The frontend refetches the portfolio after any successful response.
- Same key + different operation/symbol/quantity -> `409 IDEMPOTENCY_CONFLICT`.
- Same key used by different users -> independent; both may execute and each replays only its own response.
- Key scope is per user: `UNIQUE (user_id, idempotency_key)`.
- One key per logical request. A BUY and a SELL cannot share a key.
- Retention: 7 days. A documented cleanup statement is:

```sql
DELETE FROM trade_idempotency
WHERE created_at < CURRENT_TIMESTAMP - INTERVAL '7 days';
```

Automated scheduling is not part of P0-3. After cleanup, an old key may execute again; clients must not reuse keys beyond the retention window.

---

## 7. Lock sequence and exception mapping

### Sequence

1. `SELECT set_config('lock_timeout', '3s', true)`.
2. Claim insert (`ON CONFLICT DO NOTHING`) - may take a `FOR KEY SHARE` lock on `users`.
3. `PortfolioRepository.lockByUserId` - `SELECT ... FOR UPDATE`.
4. Mutations and reads under the anchor.
5. Commit.

No wallet or position `FOR UPDATE` is used. If added later: `portfolio -> wallet -> position`.

### Lock timeout and SQLState mapping

| SQLState | Meaning | Spring exception | HTTP |
|----------|---------|------------------|------|
| `55P03` | lock not available / lock timeout | `PessimisticLockingFailureException` | `409 TRADE_CONFLICT` |
| `40P01` | deadlock detected | `CannotAcquireLockException` (extends `PessimisticLockingFailureException`) | `409 TRADE_CONFLICT` |
| `57014` | statement canceled (timeout) | `QueryTimeoutException` | `409 TRADE_CONFLICT` |
| `23505` | unique violation outside idempotency claim | `DataIntegrityViolationException` | existing `409 DATA_INTEGRITY_VIOLATION` |

`GlobalExceptionHandler` adds an explicit handler for `PessimisticLockingFailureException` and `QueryTimeoutException`. In Spring Framework 6.1.21, `CannotAcquireLockException` extends `PessimisticLockingFailureException`, so the parent handler already catches it. A dedicated child handler is optional, not mandatory. Exceptions are not swallowed inside the transaction.

The idempotency claim itself never raises `23505` because of `ON CONFLICT DO NOTHING`. A foreign-key violation on `users` remains a `DataIntegrityViolationException`.

### Rollback and serialization

- `TradeExecutionService` uses `rollbackFor = Exception.class`.
- `ObjectMapper.writeValueAsString` runs inside the transaction.
- `JsonProcessingException` is wrapped in `ApiException(500, "INTERNAL_ERROR", ...)`, so the trade, wallet/position changes, transaction row, and claim all roll back.
- The response is stored only after successful serialization.

---

## 8. HTTP timeouts

`AppConfig`:

```java
@Bean
public RestTemplate restTemplate(RestTemplateBuilder builder,
        @Value("${trade.http.connect-timeout-ms:2000}") long connectMs,
        @Value("${trade.http.read-timeout-ms:10000}") long readMs) {
    return builder
        .setConnectTimeout(Duration.ofMillis(connectMs))
        .setReadTimeout(Duration.ofMillis(readMs))
        .build();
}
```

Properties:

```properties
spring.jpa.open-in-view=false
trade.http.connect-timeout-ms=${TRADE_HTTP_CONNECT_TIMEOUT_MS:2000}
trade.http.read-timeout-ms=${TRADE_HTTP_READ_TIMEOUT_MS:10000}
trade.lock-timeout=${TRADE_LOCK_TIMEOUT:3s}
```

- Connect: 2 seconds.
- Read: 10 seconds. This is deliberately longer than the draft's 5 seconds so existing `/history` calls are less likely to regress. It remains bounded.
- If `/history` still times out, a separate longer-timeout client is an optional follow-up, not P0-3.
- `PortfolioService` uses the shared bean and maps `RestClientException` to `503 UPSTREAM_UNAVAILABLE`; invalid prices map to `503 UPSTREAM_INVALID_PRICE` via `TradeRules.validatePrice`.

---

## 9. Frontend changes

### `frontend/src/services/api.js`

- Extend `request` to accept an options object with extra headers and a sandbox-fallback flag:

```js
async function request(method, path, body, isPublic = false, options = {})
```

- Trade calls pass `{ 'Idempotency-Key': key }` and `allowSandboxFallback: false`.
- On a network failure (no HTTP status):
  - Trade POSTs: do not call `setApiMode('SANDBOX')`; throw `{ status: 0, code: 'NETWORK_ERROR', outcomeUnknown: true }`.
  - Other requests: preserve existing fallback behavior.
- `api.trade.buy(symbol, quantity, idempotencyKey)` and `sell(...)` pass the key through.
- Existing sandbox mode still simulates trades when the user explicitly selected SANDBOX. It does not simulate a failed live trade.

### `frontend/src/components/TradingPanel.jsx`

- Add `useRef` values:
  - `inFlightRef` for a synchronous double-submit guard.
  - `pendingKeyRef` holding `{ key, signature }`.
- Signature: `${tradeType}:${activeSymbol}:${quantity}`.
- On submit:
  1. If `inFlightRef.current`, return.
  2. Set `inFlightRef.current = true` before any async call.
  3. If no pending key or the signature changed, generate a key.
  4. Send the trade with the key.
  5. On success: clear the pending key, reset quantity, call `onTradeSuccess`.
  6. On definitive 400 validation: clear the pending key.
  7. On 409 `IDEMPOTENCY_CONFLICT`: clear the pending key; the payload/key pair was invalid.
  8. On 409 `TRADE_CONFLICT`, 503, 5xx, or network/unknown outcome: keep the key so a retry replays safely.
  9. Finally: clear `inFlightRef`, set `isExecuting(false)`.
- UUID generation:
  - Prefer `crypto.randomUUID()`.
  - Fallback to `crypto.getRandomValues(new Uint8Array(16))` formatted as UUID v4.
  - If no secure RNG exists, fail closed with a visible error; do not silently send a trade without a key.
- The button remains disabled while `isExecuting`.
- No new frontend test dependency. Verification is manual: double-click, network drop, retry, payload change, sandbox mode.

---

## 10. Error contract additions

Existing P0-2 codes and statuses are unchanged.

| Situation | HTTP | Code |
|-----------|------|------|
| Absent key | - | no idempotency (allowed) |
| Blank, oversized, invalid-character, or duplicate key header | 400 | `INVALID_IDEMPOTENCY_KEY` |
| Same key, different operation/symbol/quantity, or incomplete stored row | 409 | `IDEMPOTENCY_CONFLICT` |
| Lock timeout, deadlock, or lock-wait cancellation | 409 | `TRADE_CONFLICT` |
| Existing P0-2 validation, funds, shares, upstream, integrity errors | unchanged | unchanged |

---

## 11. Tests

### 11.1 Unit tests (Mockito, no database)

- `IdempotencyRulesTest`
  - Key absent is allowed.
  - Blank, whitespace, >100 chars, invalid characters, duplicate header rejected.
  - Hash: `1.25` equals `1.2500`; symbol case/whitespace normalized before hashing; BUY vs SELL differ; different symbol/quantity differ; UTF-8 stable; 64 lowercase hex.
- `TradeServiceTest` (rewritten for the orchestrator)
  - Invalid symbol/quantity makes no repository or upstream calls.
  - Invalid key fails before price fetch.
  - Fast-path replay returns stored body without calling `fetchPrice` or `TradeExecutionService`.
  - Hash mismatch returns `IDEMPOTENCY_CONFLICT`.
  - Upstream failure re-checks idempotency and replays a committed winner.
  - Price fetch occurs before `TradeExecutionService` is invoked.
  - 3-arg overload delegates with a null key.
- `TradeExecutionServiceTest`
  - Buy: wallet -> funds -> position order under the portfolio anchor.
  - Sell: position -> shares -> wallet order under the portfolio anchor.
  - `lockByUserId` is called before wallet/position reads (`InOrder`).
  - New position is created with final quantity/average cost, not zero-then-update.
  - Full sell deletes the position.
  - Insufficient funds/shares mutate nothing.
  - Claim `0` + matching hash returns replay; mismatch returns `IDEMPOTENCY_CONFLICT`.
  - Claim `0` + null body returns `IDEMPOTENCY_CONFLICT`.
  - Serialization failure throws and does not return a success result.
  - Response map keys match the P0-2 BUY/SELL shapes.
- `TradeControllerTest` (MockMvc)
  - Absent header calls the 3/4-arg method with null.
  - Valid header passes through.
  - Duplicate header returns `INVALID_IDEMPOTENCY_KEY`.
  - Replay sets `Idempotency-Replayed: true` and the stored body.
  - JSON content type on success.
- `GlobalExceptionHandlerTest`
  - Lock timeout/deadlock -> `409 TRADE_CONFLICT`.
  - Existing mappings unchanged.
- `AppConfigTest` (optional)
  - The shared `RestTemplate` has non-zero connect/read timeouts.

### 11.2 PostgreSQL integration tests

Use Testcontainers with `postgres:15-alpine` (matches `docker-compose.yml`). Annotate each class with `@Testcontainers(disabledWithoutDocker = true)`. Use real Flyway migrations and a JDK `HttpServer` price stub via `@DynamicPropertySource`. Do not annotate test methods with `@Transactional`. Use separate threads, latches/barriers, and invariant assertions. Set a Hikari pool large enough for the thread count.

Cases:

1. Two concurrent buys beyond the balance: no overdraw; final balance equals the sum of successful debits.
2. Two concurrent sells beyond the holding: no oversell; quantity never negative.
3. Two concurrent first buys of the same symbol: exactly one position row; both requests succeed or one returns a clean conflict; no duplicate rows.
4. Same key sequential: one `transactions` row, one debit, identical first/replay body, replay header.
5. Same key concurrent: one mutation; both responses 200 and byte-identical.
6. Same key, different payload: `409 IDEMPOTENCY_CONFLICT`; no mutation.
7. Same key, two different users: both execute; each replay returns its own body.
8. Failed trade (insufficient funds/shares) then same-key retry: executes; no idempotency row after the failure.
9. Lock timeout: hold the portfolio lock in another transaction; a trade returns `409 TRADE_CONFLICT` within the bound.
10. Serialization failure: inject a throwing `ObjectMapper`; wallet, position, transaction, and claim rows are all absent.
11. Slow price stub with a small DB pool: a concurrent DB read succeeds while the price call is in flight (proves no connection is held).
12. V9 migration applies; paired response constraint, operation check, hash check, and unique constraint are enforced.
13. Full sell deletes the position; a concurrent buy after the sell creates one new row.
14. Header absent: two identical trades execute (documented no-dedup behavior).
15. Blank/oversized key: `400 INVALID_IDEMPOTENCY_KEY`.

Integration tests are named `*IT` so the default `mvn test` does not run them. They can be run explicitly with `mvn -Dtest='*IT' test` when Docker is available. The `disabledWithoutDocker` annotation prevents failure on machines without Docker.

### 11.3 Existing tests

The 14 P0-2 unit tests must be updated for the new constructors and repository methods, not deleted or weakened. No test result is claimed until executed.

---

## 12. Implementation sequence

1. Add timeout properties and shared `RestTemplate`; update `PortfolioService`.
2. Add `spring.jpa.open-in-view=false` and V9 migration/entity/repository.
3. Add `IdempotencyRules` and unit tests.
4. Extract `TradeExecutionService`; remove `@Transactional` from `TradeService`; move mutation logic; keep P0-2 validation order.
5. Add portfolio `lockByUserId`, `set_config` lock timeout, claim insert, replay branch, completion update.
6. Add `TradeResult`, controller header handling, JSON response, replay header.
7. Add exception handlers for lock timeout/deadlock.
8. Update existing unit tests and add new unit tests.
9. Add Testcontainers dependencies and integration tests.
10. Update frontend `api.js` and `TradingPanel.jsx`.
11. Update API/database docs after implementation.
12. Run `mvn test`, `mvn package`, and frontend `npm run build`/`npm run lint` when the environment allows. Report actual results only.

---

## 13. Separate security backlog (not P0-3)

These are pre-existing issues and must not be bundled into P0-3:

- `frontend/src/services/api.js` `logRequest` prints the `Authorization` header (Bearer token) to the browser console. Redact secrets.
- `TradeController` assumes a non-null principal. Prefer `@AuthenticationPrincipal UUID userId` or an explicit 401.
- The default JWT secret in `application.properties` is development-only. Deployment must override it.

These should be tracked separately and fixed under a security task.

---

## 14. Optional improvements (not P0-3 requirements)

- Batch or bound the N+1 portfolio price calls.
- Add a scheduled retention cleanup job for `trade_idempotency`.
- Add a separate longer-timeout `RestTemplate` for `/market/history`.
- Validate V8 constraints after cleaning legacy rows.
- Add `wallets.cash_balance NOT NULL` after a data audit.
- Add a frontend retry/status-lookup action for unknown outcomes.
- Add automated frontend tests (requires a test runner dependency).

---

## 15. Acceptance criteria

1. No concurrent sequence produces negative cash or an oversold position.
2. Two concurrent requests with the same user/key produce exactly one financial mutation and identical responses.
3. Same key + different payload returns `409 IDEMPOTENCY_CONFLICT`.
4. Failed trades persist no idempotency row and remain retryable.
5. No DB connection is held during the outbound price fetch.
6. All outbound calls are bounded by connect/read timeouts and map to existing upstream error codes.
7. Lock waits are bounded; timeout/deadlock returns `409 TRADE_CONFLICT`.
8. Per-user trades serialize; different users proceed in parallel.
9. P0-2 validation, response shapes, and error codes are preserved except the documented missing-portfolio precedence.
10. All idempotency lookups and updates are scoped by user id.
11. `mvn test` and `mvn package` pass when run. Existing tests remain green after updates.
12. V9 is implemented; integration tests are authored and skipped without Docker. No test is claimed as passed until executed.

---

## 16. Known limitations and unresolved risks

- **Portfolio-only lock depends on discipline.** A future writer that bypasses the anchor can break serialization. Documented invariant and code review are the mitigation.
- **Optional key.** Clients that omit `Idempotency-Key` get no deduplication.
- **Duplicate upstream calls.** Simultaneous first attempts may both fetch a price before the claim resolves; only one mutation occurs.
- **Historical replay.** Replay returns the original `remainingBalance`, not the current balance.
- **Retention.** Rows are kept 7 days; no scheduler is implemented. After cleanup, an old key may execute again.
- **3-second lock timeout.** Extreme contention can return `409 TRADE_CONFLICT`; clients may retry. Integration tests use a 1-second timeout for speed.
- **10-second read timeout.** This may still be unsuitable for cold `/history` calls; needs measurement.
- **Frontend lint.** `npm run lint` currently fails in `eslint.config.js` because `reactHooks.configs.flat` is undefined with the installed plugin version. This is pre-existing and unrelated to P0-3; `npm run build` passes.
- **No frontend test runner.** Frontend behavior is verified manually and by production build, not automated tests.

## 17. Approval items

1. Use portfolio-only pessimistic locking (no wallet/position locks).
2. Disable OSIV (`spring.jpa.open-in-view=false`).
3. Use 2-second connect and 10-second read timeouts.
4. Use a 3-second `lock_timeout` and map lock waits to `409 TRADE_CONFLICT`.
5. Retain idempotency rows for 7 days; defer automated cleanup.
6. Keep `Idempotency-Key` optional; add the three error codes.
7. Accept the documented missing-portfolio precedence deviation.
8. Use a native `ON CONFLICT` claim through the JPA repository (no separate claim transaction).
9. Add Testcontainers only as test-scoped dependencies; no frontend test dependency.

## 18. Implementation and verification results

Implemented on 2026-11-23. No commits, pushes, or branch changes were made.

### Backend

- Shared timeout-bounded `RestTemplate` (2s connect / 10s read).
- `spring.jpa.open-in-view=false`.
- V9 idempotency migration, entity, repository, `IdempotencyRules`, and `TradeResult`.
- `TradeExecutionService` owns the transaction boundary and the portfolio lock; `TradeService` orchestrates validation, replay, and price fetching outside the transaction.
- Lock conflicts map to `409 TRADE_CONFLICT`; `CannotAcquireLockException` is handled by the `PessimisticLockingFailureException` parent handler.
- Controller accepts the optional header, rejects duplicates, returns JSON, and sets `Idempotency-Replayed: true` on replay.

### Executed test results

| Suite | Command | Result |
|-------|---------|--------|
| Unit tests | `mvn test` | 48 passed, 0 failed, 0 errors, 0 skipped |
| PostgreSQL 15 integration tests | `mvn -Dtest='*IT' test` | 14 passed, 0 failed, 0 errors, 0 skipped |
| Backend package | `mvn package` | BUILD SUCCESS |
| Frontend production build | `npm run build` | Passed |
| Frontend lint | `npm run lint` | Failed in pre-existing ESLint config (`reactHooks.configs.flat` undefined) |

Integration tests verified:

1. Concurrent buys do not overdraw.
2. Concurrent sells do not oversell.
3. Concurrent first buys create exactly one position row.
4. Same-key sequential requests replay byte-identically with one mutation.
5. Same-key concurrent requests produce one mutation and identical bodies.
6. Same key with a different payload returns `IDEMPOTENCY_CONFLICT` with no mutation.
7. The same key is independent per user.
8. A failed trade leaves no claim and the same key remains retryable.
9. A held portfolio lock produces a bounded `PessimisticLockingFailureException`.
10. A serialization failure rolls back wallet, position, transaction, and claim.
11. No DB connection is held during the outbound price call (Hikari active connections = 0).
12. Flyway V9 applies and its unique, format, operation, pair, and status constraints are enforced.
13. An absent key executes twice, as documented.
14. A blank key is rejected before any write.

### Environment notes

- Testcontainers was pinned to `1.21.4` because the Spring Boot 3.2 default (`1.19.3`) could not negotiate with Docker Engine 29 / Docker Desktop 4.99.
- Docker Desktop exposes its engine at `npipe:////./pipe/dockerDesktopLinuxEngine`; tests were run with `DOCKER_HOST` set to that value.
- A singleton container is started lazily and kept for the JVM so Spring's cached contexts never point at a stopped container.
- `@SpyBean ObjectMapper` is used only in the serialization-rollback test so the HTTP client's read path still works.

### Remaining verification gaps

- The 10-second read timeout is not measured against cold `/history` calls.
- Frontend behavior (double-click, network drop, retry, payload change, explicit sandbox mode) is verified manually, not by automated tests.
- Retention cleanup is documented but not scheduled.

## 19. Post-review frontend remediation

Implemented after manual review findings, without changing Java code:

- Live API failures no longer change the selected API mode or automatically switch to sandbox.
- Dashboard financial and market-data loaders no longer retry silently through sandbox paths.
- Sandbox accounts are explicitly labelled as local demo accounts and sandbox login validates a locally stored digest; this is not represented as secure authentication.
- Registered-account authentication remains handled by Java/PostgreSQL and is isolated from sandbox local storage.
- Failed live trades remain failed/unknown and cannot execute through sandbox code.
- Candle charts now show loading, empty-data, and error states. Mock candle data remains available only when sandbox mode was already explicitly selected.

### Post-remediation verification

| Check | Result |
|-------|--------|
| `mvn test` | 48 passed, 0 failed, 0 errors, 0 skipped |
| `mvn -Dtest=*IT test` | 14 passed, 0 failed, 0 errors, 0 skipped |
| `npm run build` | Passed |
| `npm run lint` | Still blocked before source analysis by `reactHooks.configs.flat.recommended` with installed `eslint-plugin-react-hooks@5.2.0` |
| Wrong-password login in browser | Verified in section 21 |
| Explicit sandbox registration/login/trade isolation | Verified in section 21 |
| LIVE request failure preserves mode | Verified in section 21 |
| Live candle success/failure rendering | Verified in section 21 |

### Docker smoke-test blocker

`docker compose up --build` initially failed because `backend-python/Dockerfile` copied only `main.py` (missing the imported `rag/` package) and `docker-compose.yml` did not set `DB_URL` for `java-service`. Both were corrected in the uncommitted P0-3 runtime work:

- `backend-python/Dockerfile` now copies the `rag/` package into the image.
- `docker-compose.yml` passes the PostgreSQL service hostname to the Java service.

The full stack starts successfully after these corrections; see section 21.

## 20. Final authenticated browser verification results

Runtime tested on 2026-12-03 with Docker Compose, PostgreSQL 15, Java Spring Boot, Python FastAPI, and disposable LIVE and SANDBOX accounts. The earlier 2026-11-23 pass is historical; the results below are the final evidence after the approved minimal fixes in section 21. Screenshot capture worked and is referenced for the chart check.

| Scenario | Result | Evidence |
|----------|--------|----------|
| Compose service startup and Flyway | PASS | PostgreSQL healthy; Flyway version 9; Python `/docs` 200; Java `/api/market/price/AAPL` 200; frontend `/`, `/login`, `/dashboard` all 200 |
| Disposable registered-account registration | PASS | Registration returned success and the UI displayed the confirmation message; one PostgreSQL user and wallet created |
| Registered-account wrong password | PASS | `POST /api/auth/login` returned 401; UI displayed `Invalid email or password.`; email/password inputs retained their values; no page unmount |
| Registered-account correct credentials | PASS | `POST /api/auth/login` returned 200; dashboard reached in LIVE mode |
| Sandbox registration and explicit mode label | PASS | UI displayed `SANDBOX SIMULATOR` and the local-demo separation notice; registration confirmation shown |
| Sandbox wrong password | PASS | UI displayed `Invalid email or password.`; inputs retained; then correct login succeeded without reload |
| Sandbox correct login | PASS | Mock token stored locally; dashboard loaded in `SANDBOX` mode |
| Sandbox wallet and initial balance | PASS | Local wallet initialized at `$10,000.00` virtual funds |
| Sandbox buy | PASS | Local storage showed one AAPL position and one BUY transaction; wallet decreased by the executed amount |
| Sandbox sell | PASS | Position removed, SELL transaction recorded, wallet credited, history updated |
| Sandbox state isolated from PostgreSQL | PASS | Sandbox email, username, transactions, and idempotency rows returned count 0 in PostgreSQL |
| Sandbox persistence after browser refresh | PASS | Reload of `/dashboard` retained the SANDBOX session and local demo state |
| LIVE request failure preserves mode | PASS | Failed LIVE market request returned 500 and the UI stated the selected API was unavailable; `apex_api_mode` remained `LIVE`; no sandbox switch |
| Failed LIVE trade cannot execute in SANDBOX | PASS | Invalid LIVE trade returned 400 `INVALID_SYMBOL`; mode remained `LIVE`; SANDBOX local storage unchanged |
| Unknown-outcome trade protection | PASS | Deterministic one-shot fetch wrapper committed the trade, discarded the response, and surfaced `The trade outcome is unknown. Retry the same order to check it safely.`; retry reused key `32af0de6-27eb-4ba9-9e6b-95c9df850540`, returned replay 200 with `Idempotency-Replayed: true`, and caused no additional mutation (2 transactions, 2 keys, wallet `9310.60`) |
| LIVE candle response shape | PASS | `/api/market/history/AAPL?period=1mo&interval=1d` returned 200 with valid date/open/high/low/close/volume data |
| LIVE period control | PASS | Changing period requested the matching `/api/market/history/AAPL?...` URL and returned 200 |
| LIVE chart renders despite signal failure | PASS | `/api/market/signal/AAPL` returned 500, but valid history stayed rendered; only the signal sidebar showed `No AI Signal Loaded` |
| LIVE chart candle rendering | PASS | After the Y-domain fix, the chart drew 22 candle bodies and 22 wicks with Y-axis ticks (`$325.08`-`$360.83`); confirmed by screenshot |
| Empty candle-data state (controlled test) | PASS | A labelled one-shot response double (`data: []`) produced `No candle data is available for this symbol and period.` with zero candles; this is a controlled frontend test, not a backend behavior change |
| Genuine history failure state | PASS | With Java stopped, the chart showed `The selected API is unavailable.` and the mode stayed `LIVE`; no mock candles |
| SPA deep-link refresh | PASS | `/dashboard` reload kept the session; authenticated `/login` redirected to `/dashboard` |
| Same-key replay | PASS | Repeated BUY with the captured key returned 200 with byte-identical body and `Idempotency-Replayed: true`; PostgreSQL transaction count stayed one |
| Same key with changed payload | PASS | Same key with quantity 2 returned 409 `IDEMPOTENCY_CONFLICT`; transaction count and position unchanged |
| Rapid double submission | PASS | Two rapid BUY clicks produced one additional 200 mutation, not two; final count matched distinct executions |
| Final LIVE account state | PASS | 3 BUY transactions, 3 idempotency rows, wallet `8965.46`; SANDBOX remains absent from PostgreSQL |

### Executed test summary

| Suite | Command | Result |
|-------|---------|--------|
| Backend unit tests | `mvn test` | 48 passed, 0 failed, 0 errors, 0 skipped |
| PostgreSQL 15 integration tests | `mvn -Dtest='*IT' test` | 14 passed, 0 failed, 0 errors, 0 skipped |
| Frontend production build | `npm run build` | Passed |
| Frontend lint | `npm run lint` | Failed before source analysis: `TypeError: Cannot read properties of undefined (reading 'recommended')` in `frontend/eslint.config.js` with `eslint-plugin-react-hooks@5.2.0`; pre-existing and outside the approved file scope |

## 21. Approved minimal fixes (second remediation)

Implemented after the section 20 findings, without changing backend behavior or adding features:

| File | Fix |
|------|-----|
| `frontend/src/hooks/useAuth.jsx` | Removed global `setIsLoading` from `login`/`register` so `AuthPage` no longer unmounts mid-request; initial hydration loading is preserved. This makes error and success messages visible. |
| `frontend/nginx.conf` (new) + `frontend/Dockerfile` | Nginx SPA fallback `try_files $uri $uri/ /index.html`; image copies the config. Direct `/login` and `/dashboard` navigation now works. |
| `frontend/src/pages/Dashboard.jsx` | Replaced coupled `Promise.all` with `Promise.allSettled`; separate `historyError` and `signalError`; valid history renders when the signal fails; no mode switch or mock LIVE candles. |
| `frontend/src/components/CandleChart.jsx` | Verification defect: candles were invisible because the candle layer had no Y-axis `dataKey`, producing domain `[null, null]` and non-finite coordinates. Computes the Y domain from `low`/`high` and rejects non-finite coordinates. |

### Defect found during verification

The first post-fix screenshot showed axes and dates but no candles. Inspection of the chart's React fiber showed the Y scale domain as `[null, null]` and `CandleLayer` mapping prices to `null`, so every candle was skipped. Root cause: the candle layer is a `Customized` child with no Y `dataKey`, leaving the Y axis without a numeric domain. Fix: `CandleChart.jsx` now derives `yDomain` from the low/high values and requires every coordinate to be finite. Re-verified: 22 bodies and 22 wicks rendered.

### Notes and limitations

- The unknown-outcome and empty-candle scenarios used deterministic one-shot browser doubles. They are clearly labelled controlled tests, not real backend responses; no backend behavior was changed for them.
- Frontend lint remains blocked by the pre-existing ESLint configuration error; no source-level lint result is claimed.
- `isBackendOffline` still never resets to `false`; this is pre-existing and was intentionally left unchanged.
- The `/api/market/signal/AAPL` endpoint still returns 500 after roughly 10 seconds; the chart now renders independently of that failure.
- The independent audit flagged the pre-existing hardcoded default database credentials in `docker-compose.yml` (the `POSTGRES_PASSWORD` value and the `DB_PASS` fallback). These were intentionally left unchanged in this commit; production credential hardening is a separate task.
- P0-3 changes are committed on `development`; no branch changes, history rewrites, or force-pushes were performed.
