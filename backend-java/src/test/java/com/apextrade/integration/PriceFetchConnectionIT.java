package com.apextrade.integration;

import com.apextrade.service.TradeService;
import com.zaxxer.hikari.HikariDataSource;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

import javax.sql.DataSource;
import java.math.BigDecimal;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.*;

class PriceFetchConnectionIT extends AbstractPostgresIT {

    @Autowired TradeService tradeService;
    @Autowired DataSource dataSource;

    @Test
    void priceFetchDoesNotHoldDatabaseConnection() throws Exception {
        UUID userId = createUser("1000.00");
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<?> buy = pool.submit(() -> tradeService.buy(userId, "SLOW", BigDecimal.ONE));
            assertTrue(SLOW_PRICE_STARTED.await(5, TimeUnit.SECONDS),
                    "price stub was not called");

            HikariDataSource hikari = (HikariDataSource) dataSource;
            assertEquals(0, hikari.getHikariPoolMXBean().getActiveConnections(),
                    "a database connection is held while the price call is in flight");
            assertFalse(buy.isDone(), "trade should still be waiting on the price stub");

            SLOW_PRICE_RELEASE.countDown();
            buy.get(10, TimeUnit.SECONDS);
        } finally {
            SLOW_PRICE_RELEASE.countDown();
            pool.shutdownNow();
        }
    }
}
