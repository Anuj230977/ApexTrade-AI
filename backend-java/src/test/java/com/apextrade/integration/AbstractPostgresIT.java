package com.apextrade.integration;

import com.apextrade.entity.Portfolio;
import com.apextrade.entity.Position;
import com.apextrade.entity.User;
import com.apextrade.entity.Wallet;
import com.apextrade.repository.PortfolioRepository;
import com.apextrade.repository.PositionRepository;
import com.apextrade.repository.TradeIdempotencyRepository;
import com.apextrade.repository.TransactionRepository;
import com.apextrade.repository.UserRepository;
import com.apextrade.repository.WalletRepository;
import com.sun.net.httpserver.HttpServer;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.junit.jupiter.api.BeforeEach;

import java.io.IOException;
import java.io.OutputStream;
import java.math.BigDecimal;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
abstract class AbstractPostgresIT {

    /**
     * Singleton container: started lazily on first use and kept alive for the whole JVM so that
     * Spring's cached contexts never point at a stopped container.
     */
    private static final class PostgresHolder {
        static final PostgreSQLContainer<?> INSTANCE = start();

        private static PostgreSQLContainer<?> start() {
            PostgreSQLContainer<?> container = new PostgreSQLContainer<>("postgres:15-alpine");
            container.start();
            Runtime.getRuntime().addShutdownHook(new Thread(container::stop));
            return container;
        }
    }

    static PostgreSQLContainer<?> postgres() {
        return PostgresHolder.INSTANCE;
    }

    static final CountDownLatch SLOW_PRICE_STARTED = new CountDownLatch(1);
    static final CountDownLatch SLOW_PRICE_RELEASE = new CountDownLatch(1);

    private static final HttpServer PRICE_SERVER;
    private static final int PRICE_PORT;

    static {
        try {
            PRICE_SERVER = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            PRICE_SERVER.createContext("/price/", exchange -> {
                String symbol = exchange.getRequestURI().getPath().substring("/price/".length());
                if ("SLOW".equals(symbol)) {
                    SLOW_PRICE_STARTED.countDown();
                    try {
                        SLOW_PRICE_RELEASE.await(10, TimeUnit.SECONDS);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                    }
                }
                byte[] response = ("{\"symbol\":\"" + symbol + "\",\"price\":100.00}")
                        .getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().add("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, response.length);
                try (OutputStream out = exchange.getResponseBody()) {
                    out.write(response);
                }
            });
            PRICE_SERVER.start();
            PRICE_PORT = PRICE_SERVER.getAddress().getPort();
        } catch (IOException e) {
            throw new ExceptionInInitializerError(e);
        }
    }

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", () -> postgres().getJdbcUrl());
        registry.add("spring.datasource.username", () -> postgres().getUsername());
        registry.add("spring.datasource.password", () -> postgres().getPassword());
        registry.add("spring.jpa.show-sql", () -> "false");
        registry.add("python.service.url", () -> "http://127.0.0.1:" + PRICE_PORT);
        registry.add("trade.lock-timeout", () -> "1s");
    }

    @Autowired UserRepository userRepository;
    @Autowired WalletRepository walletRepository;
    @Autowired PortfolioRepository portfolioRepository;
    @Autowired PositionRepository positionRepository;
    @Autowired TransactionRepository transactionRepository;
    @Autowired TradeIdempotencyRepository idempotencyRepository;

    @BeforeEach
    void cleanup() {
        idempotencyRepository.deleteAll();
        transactionRepository.deleteAll();
        positionRepository.deleteAll();
        portfolioRepository.deleteAll();
        walletRepository.deleteAll();
        userRepository.deleteAll();
    }

    UUID createUser(String balance) {
        User user = new User();
        user.setUsername("user-" + UUID.randomUUID());
        user.setEmail(UUID.randomUUID() + "@example.com");
        user.setPasswordHash("hash");
        userRepository.save(user);

        Wallet wallet = new Wallet();
        wallet.setUserId(user.getId());
        wallet.setCashBalance(new BigDecimal(balance));
        walletRepository.save(wallet);

        Portfolio portfolio = new Portfolio();
        portfolio.setUserId(user.getId());
        portfolioRepository.save(portfolio);
        return user.getId();
    }

    void createPosition(UUID userId, String symbol, String quantity) {
        Portfolio portfolio = portfolioRepository.findByUserId(userId).orElseThrow();
        Position position = new Position();
        position.setPortfolioId(portfolio.getId());
        position.setSymbol(symbol);
        position.setQuantity(new BigDecimal(quantity));
        position.setAverageCost(new BigDecimal("100.00"));
        positionRepository.save(position);
    }

    Wallet walletOf(UUID userId) {
        return walletRepository.findByUserId(userId).orElseThrow();
    }

    long transactionCount(UUID userId) {
        return transactionRepository.findAll().stream()
                .filter(tx -> userId.equals(tx.getUserId()))
                .count();
    }
}
