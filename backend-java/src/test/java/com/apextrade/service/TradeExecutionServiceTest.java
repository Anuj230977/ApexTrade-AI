package com.apextrade.service;

import com.apextrade.dto.TradeResult;
import com.apextrade.entity.Portfolio;
import com.apextrade.entity.Position;
import com.apextrade.entity.TradeIdempotency;
import com.apextrade.entity.Transaction;
import com.apextrade.entity.Wallet;
import com.apextrade.exception.ApiException;
import com.apextrade.repository.PortfolioRepository;
import com.apextrade.repository.PositionRepository;
import com.apextrade.repository.TradeIdempotencyRepository;
import com.apextrade.repository.TransactionRepository;
import com.apextrade.repository.WalletRepository;
import com.apextrade.validation.IdempotencyRules;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityManager;
import jakarta.persistence.Query;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;

import java.math.BigDecimal;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class TradeExecutionServiceTest {

    private WalletRepository walletRepository;
    private PortfolioRepository portfolioRepository;
    private PositionRepository positionRepository;
    private TransactionRepository transactionRepository;
    private TradeIdempotencyRepository idempotencyRepository;
    private EntityManager entityManager;
    private Query query;
    private ObjectMapper objectMapper;
    private TradeExecutionService service;

    private final UUID userId = UUID.randomUUID();
    private final UUID portfolioId = UUID.randomUUID();
    private final BigDecimal price = new BigDecimal("100.00");

    @BeforeEach
    void setup() {
        walletRepository = mock(WalletRepository.class);
        portfolioRepository = mock(PortfolioRepository.class);
        positionRepository = mock(PositionRepository.class);
        transactionRepository = mock(TransactionRepository.class);
        idempotencyRepository = mock(TradeIdempotencyRepository.class);
        entityManager = mock(EntityManager.class);
        query = mock(Query.class);
        objectMapper = new ObjectMapper();
        when(entityManager.createNativeQuery(anyString())).thenReturn(query);
        when(query.setParameter(anyString(), any())).thenReturn(query);
        service = new TradeExecutionService(walletRepository, portfolioRepository, positionRepository,
                transactionRepository, idempotencyRepository, entityManager, objectMapper, "3s");
    }

    @Test
    void buyLocksPortfolioBeforeWalletAndPositionReads() {
        Portfolio portfolio = portfolio();
        Wallet wallet = wallet("1000.00");
        when(portfolioRepository.lockByUserId(userId)).thenReturn(Optional.of(portfolio));
        when(walletRepository.findByUserId(userId)).thenReturn(Optional.of(wallet));
        when(positionRepository.findByPortfolioIdAndSymbol(portfolioId, "AAPL")).thenReturn(Optional.empty());

        service.applyBuy(userId, "AAPL", BigDecimal.ONE, price, null, null);

        InOrder order = inOrder(portfolioRepository, walletRepository, positionRepository);
        order.verify(portfolioRepository).lockByUserId(userId);
        order.verify(walletRepository).findByUserId(userId);
        order.verify(positionRepository).findByPortfolioIdAndSymbol(portfolioId, "AAPL");
    }

    @Test
    void setLockTimeoutRunsBeforePortfolioLock() {
        Portfolio portfolio = portfolio();
        Wallet wallet = wallet("1000.00");
        when(portfolioRepository.lockByUserId(userId)).thenReturn(Optional.of(portfolio));
        when(walletRepository.findByUserId(userId)).thenReturn(Optional.of(wallet));
        when(positionRepository.findByPortfolioIdAndSymbol(portfolioId, "AAPL")).thenReturn(Optional.empty());

        service.applyBuy(userId, "AAPL", BigDecimal.ONE, price, null, null);

        InOrder order = inOrder(entityManager, portfolioRepository);
        order.verify(entityManager).createNativeQuery(contains("set_config('lock_timeout'"));
        order.verify(portfolioRepository).lockByUserId(userId);
        verify(query).setParameter("timeout", "3s");
    }

    @Test
    void insufficientFundsMakesNoStateChange() {
        Portfolio portfolio = portfolio();
        Wallet wallet = wallet("10.00");
        when(portfolioRepository.lockByUserId(userId)).thenReturn(Optional.of(portfolio));
        when(walletRepository.findByUserId(userId)).thenReturn(Optional.of(wallet));

        ApiException exception = assertThrows(ApiException.class,
                () -> service.applyBuy(userId, "AAPL", BigDecimal.ONE, price, null, null));

        assertEquals("INSUFFICIENT_FUNDS", exception.getCode());
        assertEquals(new BigDecimal("10.00"), wallet.getCashBalance());
        verify(walletRepository, never()).save(any());
        verify(positionRepository, never()).save(any());
        verify(transactionRepository, never()).save(any());
    }

    @Test
    void buyCreatesNewPositionWithFinalValues() {
        Portfolio portfolio = portfolio();
        Wallet wallet = wallet("1000.00");
        when(portfolioRepository.lockByUserId(userId)).thenReturn(Optional.of(portfolio));
        when(walletRepository.findByUserId(userId)).thenReturn(Optional.of(wallet));
        when(positionRepository.findByPortfolioIdAndSymbol(portfolioId, "AAPL")).thenReturn(Optional.empty());

        service.applyBuy(userId, "AAPL", new BigDecimal("2"), price, null, null);

        verify(positionRepository).save(argThat(p ->
                "AAPL".equals(p.getSymbol())
                        && new BigDecimal("2").compareTo(p.getQuantity()) == 0
                        && price.compareTo(p.getAverageCost()) == 0));
        assertEquals(new BigDecimal("800.00"), wallet.getCashBalance());
        verify(transactionRepository).save(argThat(tx ->
                "BUY".equals(tx.getTransactionType()) && "AAPL".equals(tx.getSymbol())));
    }

    @Test
    void buyResponseKeysMatchP02Shape() throws Exception {
        Portfolio portfolio = portfolio();
        Wallet wallet = wallet("1000.00");
        when(portfolioRepository.lockByUserId(userId)).thenReturn(Optional.of(portfolio));
        when(walletRepository.findByUserId(userId)).thenReturn(Optional.of(wallet));
        when(positionRepository.findByPortfolioIdAndSymbol(portfolioId, "AAPL")).thenReturn(Optional.empty());

        TradeResult result = service.applyBuy(userId, "AAPL", BigDecimal.ONE, price, null, null);

        JsonNode json = objectMapper.readTree(result.body());
        assertTrue(json.has("symbol"));
        assertTrue(json.has("quantity"));
        assertTrue(json.has("price"));
        assertTrue(json.has("totalCost"));
        assertTrue(json.has("remainingBalance"));
        assertFalse(json.has("totalProceeds"));
    }

    @Test
    void sellLocksPortfolioBeforePositionAndWallet() {
        Portfolio portfolio = portfolio();
        Position position = position("2.0000");
        Wallet wallet = wallet("0.00");
        when(portfolioRepository.lockByUserId(userId)).thenReturn(Optional.of(portfolio));
        when(positionRepository.findByPortfolioIdAndSymbol(portfolioId, "AAPL")).thenReturn(Optional.of(position));
        when(walletRepository.findByUserId(userId)).thenReturn(Optional.of(wallet));

        service.applySell(userId, "AAPL", BigDecimal.ONE, price, null, null);

        InOrder order = inOrder(portfolioRepository, positionRepository, walletRepository);
        order.verify(portfolioRepository).lockByUserId(userId);
        order.verify(positionRepository).findByPortfolioIdAndSymbol(portfolioId, "AAPL");
        order.verify(walletRepository).findByUserId(userId);
    }

    @Test
    void insufficientSharesMakesNoStateChange() {
        Portfolio portfolio = portfolio();
        Position position = position("1.0000");
        Wallet wallet = wallet("100.00");
        when(portfolioRepository.lockByUserId(userId)).thenReturn(Optional.of(portfolio));
        when(positionRepository.findByPortfolioIdAndSymbol(portfolioId, "AAPL")).thenReturn(Optional.of(position));
        when(walletRepository.findByUserId(userId)).thenReturn(Optional.of(wallet));

        ApiException exception = assertThrows(ApiException.class,
                () -> service.applySell(userId, "AAPL", new BigDecimal("2"), price, null, null));

        assertEquals("INSUFFICIENT_SHARES", exception.getCode());
        assertEquals(new BigDecimal("1.0000"), position.getQuantity());
        assertEquals(new BigDecimal("100.00"), wallet.getCashBalance());
        verify(positionRepository, never()).save(any());
        verify(positionRepository, never()).delete(any());
        verify(walletRepository, never()).save(any());
    }

    @Test
    void fullSellDeletesPosition() {
        Portfolio portfolio = portfolio();
        Position position = position("2.0000");
        Wallet wallet = wallet("100.00");
        when(portfolioRepository.lockByUserId(userId)).thenReturn(Optional.of(portfolio));
        when(positionRepository.findByPortfolioIdAndSymbol(portfolioId, "AAPL")).thenReturn(Optional.of(position));
        when(walletRepository.findByUserId(userId)).thenReturn(Optional.of(wallet));

        service.applySell(userId, "AAPL", new BigDecimal("2"), price, null, null);

        verify(positionRepository).delete(position);
        verify(positionRepository, never()).save(position);
        assertEquals(new BigDecimal("300.00"), wallet.getCashBalance());
    }

    @Test
    void claimedZeroWithMatchingRowReplays() {
        String key = "key-1";
        String hash = IdempotencyRules.canonicalHash("BUY", "AAPL", BigDecimal.ONE);
        when(idempotencyRepository.tryClaim(userId, key, hash, "BUY")).thenReturn(0);
        when(idempotencyRepository.findByUserIdAndIdempotencyKey(userId, key))
                .thenReturn(Optional.of(row(hash, "BUY", "{\"replay\":true}")));

        TradeResult result = service.applyBuy(userId, "AAPL", BigDecimal.ONE, price, key, hash);

        assertTrue(result.replayed());
        assertEquals("{\"replay\":true}", result.body());
        verifyNoInteractions(portfolioRepository, walletRepository, positionRepository);
    }

    @Test
    void claimedZeroWithDifferentHashConflicts() {
        String key = "key-1";
        String hash = IdempotencyRules.canonicalHash("BUY", "AAPL", BigDecimal.ONE);
        when(idempotencyRepository.tryClaim(userId, key, hash, "BUY")).thenReturn(0);
        when(idempotencyRepository.findByUserIdAndIdempotencyKey(userId, key))
                .thenReturn(Optional.of(row("other", "BUY", "{}")));

        ApiException exception = assertThrows(ApiException.class,
                () -> service.applyBuy(userId, "AAPL", BigDecimal.ONE, price, key, hash));

        assertEquals("IDEMPOTENCY_CONFLICT", exception.getCode());
        verifyNoInteractions(portfolioRepository, walletRepository, positionRepository);
    }

    @Test
    void claimedZeroWithIncompleteRowConflicts() {
        String key = "key-1";
        String hash = IdempotencyRules.canonicalHash("BUY", "AAPL", BigDecimal.ONE);
        when(idempotencyRepository.tryClaim(userId, key, hash, "BUY")).thenReturn(0);
        when(idempotencyRepository.findByUserIdAndIdempotencyKey(userId, key))
                .thenReturn(Optional.of(row(hash, "BUY", null)));

        ApiException exception = assertThrows(ApiException.class,
                () -> service.applyBuy(userId, "AAPL", BigDecimal.ONE, price, key, hash));

        assertEquals("IDEMPOTENCY_CONFLICT", exception.getCode());
    }

    @Test
    void successfulTradeCompletesClaim() {
        String key = "key-1";
        String hash = IdempotencyRules.canonicalHash("BUY", "AAPL", BigDecimal.ONE);
        when(idempotencyRepository.tryClaim(userId, key, hash, "BUY")).thenReturn(1);
        when(idempotencyRepository.complete(eq(userId), eq(key), eq(200), anyString())).thenReturn(1);
        when(portfolioRepository.lockByUserId(userId)).thenReturn(Optional.of(portfolio()));
        when(walletRepository.findByUserId(userId)).thenReturn(Optional.of(wallet("1000.00")));
        when(positionRepository.findByPortfolioIdAndSymbol(portfolioId, "AAPL")).thenReturn(Optional.empty());

        TradeResult result = service.applyBuy(userId, "AAPL", BigDecimal.ONE, price, key, hash);

        assertFalse(result.replayed());
        verify(idempotencyRepository).complete(eq(userId), eq(key), eq(200), anyString());
    }

    @Test
    void serializationFailureThrowsAndDoesNotCompleteClaim() throws Exception {
        ObjectMapper failingMapper = mock(ObjectMapper.class);
        when(failingMapper.writeValueAsString(any())).thenThrow(new JsonProcessingException("boom") {});
        TradeExecutionService failingService = new TradeExecutionService(walletRepository,
                portfolioRepository, positionRepository, transactionRepository, idempotencyRepository,
                entityManager, failingMapper, "3s");
        String key = "key-1";
        String hash = IdempotencyRules.canonicalHash("BUY", "AAPL", BigDecimal.ONE);
        when(idempotencyRepository.tryClaim(userId, key, hash, "BUY")).thenReturn(1);
        when(portfolioRepository.lockByUserId(userId)).thenReturn(Optional.of(portfolio()));
        when(walletRepository.findByUserId(userId)).thenReturn(Optional.of(wallet("1000.00")));
        when(positionRepository.findByPortfolioIdAndSymbol(portfolioId, "AAPL")).thenReturn(Optional.empty());

        ApiException exception = assertThrows(ApiException.class,
                () -> failingService.applyBuy(userId, "AAPL", BigDecimal.ONE, price, key, hash));

        assertEquals(500, exception.getStatus());
        assertEquals("INTERNAL_ERROR", exception.getCode());
        verify(idempotencyRepository, never()).complete(any(), any(), anyInt(), any());
    }

    private Portfolio portfolio() {
        Portfolio portfolio = new Portfolio();
        portfolio.setId(portfolioId);
        portfolio.setUserId(userId);
        return portfolio;
    }

    private Wallet wallet(String balance) {
        Wallet wallet = new Wallet();
        wallet.setUserId(userId);
        wallet.setCashBalance(new BigDecimal(balance));
        return wallet;
    }

    private Position position(String quantity) {
        Position position = new Position();
        position.setPortfolioId(portfolioId);
        position.setSymbol("AAPL");
        position.setQuantity(new BigDecimal(quantity));
        position.setAverageCost(price);
        return position;
    }

    private TradeIdempotency row(String hash, String operation, String body) {
        TradeIdempotency row = new TradeIdempotency();
        row.setUserId(userId);
        row.setIdempotencyKey("key-1");
        row.setRequestHash(hash);
        row.setOperation(operation);
        row.setResponseStatus(body == null ? null : 200);
        row.setResponseBody(body);
        return row;
    }
}
