package com.apextrade.integration;

import com.apextrade.dto.TradeResult;
import com.apextrade.entity.TradeIdempotency;
import com.apextrade.entity.Wallet;
import com.apextrade.exception.ApiException;
import com.apextrade.service.TradeService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.*;

class TradeConcurrencyIT extends AbstractPostgresIT {

    @Autowired TradeService tradeService;
    @Autowired JdbcTemplate jdbcTemplate;
    @Autowired PlatformTransactionManager transactionManager;

    @Test
    void concurrentBuysDoNotOverdraw() throws Exception {
        UUID userId = createUser("100.00");

        List<Object> results = runConcurrently(
                () -> tradeService.buy(userId, "AAPL", BigDecimal.ONE),
                () -> tradeService.buy(userId, "AAPL", BigDecimal.ONE));

        assertEquals(1, successes(results));
        assertEquals(1, failures(results).size());
        assertTrue(failures(results).get(0) instanceof ApiException);
        assertEquals("INSUFFICIENT_FUNDS", ((ApiException) failures(results).get(0)).getCode());
        assertEquals(new BigDecimal("0.00"), walletOf(userId).getCashBalance());
        assertEquals(1, transactionCount(userId));
        assertEquals(0, positionRepository.findByPortfolioId(portfolioId(userId)).get(0)
                .getQuantity().compareTo(BigDecimal.ONE));
    }

    @Test
    void concurrentSellsDoNotOversell() throws Exception {
        UUID userId = createUser("0.00");
        createPosition(userId, "AAPL", "1.0000");

        List<Object> results = runConcurrently(
                () -> tradeService.sell(userId, "AAPL", BigDecimal.ONE),
                () -> tradeService.sell(userId, "AAPL", BigDecimal.ONE));

        assertEquals(1, successes(results));
        assertEquals(1, failures(results).size());
        assertTrue(Set.of("INSUFFICIENT_SHARES", "POSITION_NOT_FOUND")
                .contains(((ApiException) failures(results).get(0)).getCode()));
        assertEquals(new BigDecimal("100.00"), walletOf(userId).getCashBalance());
        assertEquals(1, transactionCount(userId));
        assertTrue(positionRepository.findByPortfolioId(portfolioId(userId)).isEmpty());
    }

    @Test
    void concurrentFirstBuysCreateSinglePositionRow() throws Exception {
        UUID userId = createUser("1000.00");

        List<Object> results = runConcurrently(
                () -> tradeService.buy(userId, "AAPL", BigDecimal.ONE),
                () -> tradeService.buy(userId, "AAPL", BigDecimal.ONE));

        assertEquals(2, successes(results));
        assertEquals(1, positionRepository.findByPortfolioId(portfolioId(userId)).size());
        assertEquals(0, positionRepository.findByPortfolioId(portfolioId(userId)).get(0)
                .getQuantity().compareTo(new BigDecimal("2")));
        assertEquals(new BigDecimal("800.00"), walletOf(userId).getCashBalance());
        assertEquals(2, transactionCount(userId));
    }

    @Test
    void sameKeySequentialReplaysExactly() {
        UUID userId = createUser("1000.00");

        TradeResult first = tradeService.buy(userId, "AAPL", BigDecimal.ONE, "key-1");
        TradeResult replay = tradeService.buy(userId, "AAPL", BigDecimal.ONE, "key-1");

        assertFalse(first.replayed());
        assertTrue(replay.replayed());
        assertEquals(first.body(), replay.body());
        assertEquals(1, transactionCount(userId));
        assertEquals(new BigDecimal("900.00"), walletOf(userId).getCashBalance());
        assertEquals(1, idempotencyRepository.findByUserIdAndIdempotencyKey(userId, "key-1")
                .stream().count());
    }

    @Test
    void sameKeyConcurrentProducesSingleMutation() throws Exception {
        UUID userId = createUser("1000.00");

        List<Object> results = runConcurrently(
                () -> tradeService.buy(userId, "AAPL", BigDecimal.ONE, "key-1"),
                () -> tradeService.buy(userId, "AAPL", BigDecimal.ONE, "key-1"));

        assertEquals(2, successes(results));
        TradeResult a = (TradeResult) results.get(0);
        TradeResult b = (TradeResult) results.get(1);
        assertEquals(a.body(), b.body());
        assertEquals(1, transactionCount(userId));
        assertEquals(new BigDecimal("900.00"), walletOf(userId).getCashBalance());
    }

    @Test
    void sameKeyDifferentPayloadConflictsWithoutMutation() {
        UUID userId = createUser("1000.00");
        tradeService.buy(userId, "AAPL", BigDecimal.ONE, "key-1");

        ApiException exception = assertThrows(ApiException.class,
                () -> tradeService.buy(userId, "AAPL", new BigDecimal("2"), "key-1"));

        assertEquals(409, exception.getStatus());
        assertEquals("IDEMPOTENCY_CONFLICT", exception.getCode());
        assertEquals(1, transactionCount(userId));
        assertEquals(new BigDecimal("900.00"), walletOf(userId).getCashBalance());
    }

    @Test
    void sameKeyIsIndependentPerUser() {
        UUID alice = createUser("1000.00");
        UUID bob = createUser("500.00");

        TradeResult aliceFirst = tradeService.buy(alice, "AAPL", BigDecimal.ONE, "shared");
        TradeResult bobFirst = tradeService.buy(bob, "AAPL", BigDecimal.ONE, "shared");
        TradeResult aliceReplay = tradeService.buy(alice, "AAPL", BigDecimal.ONE, "shared");
        TradeResult bobReplay = tradeService.buy(bob, "AAPL", BigDecimal.ONE, "shared");

        assertEquals(aliceFirst.body(), aliceReplay.body());
        assertEquals(bobFirst.body(), bobReplay.body());
        assertNotEquals(aliceReplay.body(), bobReplay.body());
        assertEquals(1, transactionCount(alice));
        assertEquals(1, transactionCount(bob));
    }

    @Test
    void failedTradeLeavesNoClaimAndSameKeyRetryExecutes() {
        UUID userId = createUser("50.00");

        ApiException failure = assertThrows(ApiException.class,
                () -> tradeService.buy(userId, "AAPL", BigDecimal.ONE, "key-1"));
        assertEquals("INSUFFICIENT_FUNDS", failure.getCode());
        assertTrue(idempotencyRepository.findByUserIdAndIdempotencyKey(userId, "key-1").isEmpty());

        Wallet wallet = walletOf(userId);
        wallet.setCashBalance(new BigDecimal("150.00"));
        walletRepository.save(wallet);

        TradeResult retry = tradeService.buy(userId, "AAPL", BigDecimal.ONE, "key-1");
        assertFalse(retry.replayed());
        assertEquals(1, transactionCount(userId));
        assertTrue(idempotencyRepository.findByUserIdAndIdempotencyKey(userId, "key-1").isPresent());
    }

    @Test
    void lockTimeoutReturnsBoundedFailure() throws Exception {
        UUID userId = createUser("1000.00");
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        TransactionTemplate template = new TransactionTemplate(transactionManager);

        Thread holder = new Thread(() -> template.executeWithoutResult(status -> {
            portfolioRepository.lockByUserId(userId).orElseThrow();
            locked.countDown();
            try {
                release.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }));
        holder.start();
        assertTrue(locked.await(5, TimeUnit.SECONDS));

        try {
            assertThrows(PessimisticLockingFailureException.class,
                    () -> tradeService.buy(userId, "AAPL", BigDecimal.ONE));
        } finally {
            release.countDown();
            holder.join(10_000);
        }

        assertEquals(new BigDecimal("1000.00"), walletOf(userId).getCashBalance());
        assertEquals(0, transactionCount(userId));
    }

    @Test
    void v9MigrationAndConstraintsAreEnforced() {
        Integer applied = jdbcTemplate.queryForObject(
                "select count(*) from flyway_schema_history where version = '9' and success",
                Integer.class);
        assertEquals(1, applied);

        UUID userId = createUser("1000.00");
        String hash = "a".repeat(64);

        jdbcTemplate.update("insert into trade_idempotency (user_id, idempotency_key, request_hash, operation) values (?,?,?,?)",
                userId, "valid-key", hash, "BUY");

        assertThrows(DataIntegrityViolationException.class, () -> jdbcTemplate.update(
                "insert into trade_idempotency (user_id, idempotency_key, request_hash, operation) values (?,?,?,?)",
                userId, "valid-key", hash, "BUY"));
        assertThrows(DataIntegrityViolationException.class, () -> jdbcTemplate.update(
                "insert into trade_idempotency (user_id, idempotency_key, request_hash, operation) values (?,?,?,?)",
                userId, "bad key", hash, "BUY"));
        assertThrows(DataIntegrityViolationException.class, () -> jdbcTemplate.update(
                "insert into trade_idempotency (user_id, idempotency_key, request_hash, operation) values (?,?,?,?)",
                userId, "bad-op", hash, "HOLD"));
        assertThrows(DataIntegrityViolationException.class, () -> jdbcTemplate.update(
                "insert into trade_idempotency (user_id, idempotency_key, request_hash, operation) values (?,?,?,?)",
                userId, "bad-hash", "xyz", "BUY"));
        assertThrows(DataIntegrityViolationException.class, () -> jdbcTemplate.update(
                "insert into trade_idempotency (user_id, idempotency_key, request_hash, operation, response_status) values (?,?,?,?,?)",
                userId, "half-response", hash, "BUY", 200));
        assertThrows(DataIntegrityViolationException.class, () -> jdbcTemplate.update(
                "insert into trade_idempotency (user_id, idempotency_key, request_hash, operation, response_status, response_body) values (?,?,?,?,?,?)",
                userId, "bad-status", hash, "BUY", 500, "{}"));
    }

    @Test
    void absentKeyExecutesTwice() {
        UUID userId = createUser("1000.00");

        tradeService.buy(userId, "AAPL", BigDecimal.ONE);
        tradeService.buy(userId, "AAPL", BigDecimal.ONE);

        assertEquals(2, transactionCount(userId));
        assertEquals(new BigDecimal("800.00"), walletOf(userId).getCashBalance());
    }

    @Test
    void blankKeyIsRejectedBeforeAnyWrite() {
        UUID userId = createUser("1000.00");

        ApiException exception = assertThrows(ApiException.class,
                () -> tradeService.buy(userId, "AAPL", BigDecimal.ONE, " "));

        assertEquals(400, exception.getStatus());
        assertEquals("INVALID_IDEMPOTENCY_KEY", exception.getCode());
        assertEquals(0, transactionCount(userId));
        assertTrue(idempotencyRepository.findAll().isEmpty());
    }

    private UUID portfolioId(UUID userId) {
        return portfolioRepository.findByUserId(userId).orElseThrow().getId();
    }

    private int successes(List<Object> results) {
        return (int) results.stream().filter(r -> r instanceof TradeResult).count();
    }

    private List<ApiException> failures(List<Object> results) {
        List<ApiException> failures = new ArrayList<>();
        for (Object result : results) {
            if (result instanceof ApiException apiException) {
                failures.add(apiException);
            } else if (result instanceof Throwable throwable) {
                fail("Unexpected failure: " + throwable);
            }
        }
        return failures;
    }

    @SafeVarargs
    private final List<Object> runConcurrently(Callable<TradeResult>... tasks) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(tasks.length);
        CountDownLatch start = new CountDownLatch(1);
        List<Future<Object>> futures = new ArrayList<>();
        for (Callable<TradeResult> task : tasks) {
            futures.add(pool.submit(() -> {
                start.await();
                try {
                    return (Object) task.call();
                } catch (Exception e) {
                    return (Object) e;
                }
            }));
        }
        start.countDown();
        List<Object> results = new ArrayList<>();
        for (Future<Object> future : futures) {
            results.add(future.get(30, TimeUnit.SECONDS));
        }
        pool.shutdownNow();
        return results;
    }
}
