package com.apextrade.service;

import com.apextrade.dto.TradeResult;
import com.apextrade.entity.Portfolio;
import com.apextrade.entity.Position;
import com.apextrade.entity.Transaction;
import com.apextrade.entity.TradeIdempotency;
import com.apextrade.entity.Wallet;
import com.apextrade.exception.ApiException;
import com.apextrade.repository.PortfolioRepository;
import com.apextrade.repository.PositionRepository;
import com.apextrade.repository.TradeIdempotencyRepository;
import com.apextrade.repository.TransactionRepository;
import com.apextrade.repository.WalletRepository;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityManager;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * The single transactional write boundary for trades.
 *
 * <p>Any future writer that mutates a user's wallet, positions, or trade transactions must first
 * acquire that user's portfolio row with {@code PESSIMISTIC_WRITE}. If wallet or position locks are
 * ever added, acquire them in the order {@code portfolio -> wallet -> position}.
 */
@Service
public class TradeExecutionService {

    private final WalletRepository walletRepository;
    private final PortfolioRepository portfolioRepository;
    private final PositionRepository positionRepository;
    private final TransactionRepository transactionRepository;
    private final TradeIdempotencyRepository idempotencyRepository;
    private final EntityManager entityManager;
    private final ObjectMapper objectMapper;
    private final String lockTimeout;

    public TradeExecutionService(WalletRepository walletRepository,
                                 PortfolioRepository portfolioRepository,
                                 PositionRepository positionRepository,
                                 TransactionRepository transactionRepository,
                                 TradeIdempotencyRepository idempotencyRepository,
                                 EntityManager entityManager,
                                 ObjectMapper objectMapper,
                                 @Value("${trade.lock-timeout:3s}") String lockTimeout) {
        this.walletRepository = walletRepository;
        this.portfolioRepository = portfolioRepository;
        this.positionRepository = positionRepository;
        this.transactionRepository = transactionRepository;
        this.idempotencyRepository = idempotencyRepository;
        this.entityManager = entityManager;
        this.objectMapper = objectMapper;
        this.lockTimeout = lockTimeout;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED, rollbackFor = Exception.class)
    public TradeResult applyBuy(UUID userId, String symbol, BigDecimal quantity,
                                BigDecimal price, String idempotencyKey, String requestHash) {
        setLockTimeout();

        if (idempotencyKey != null) {
            int claimed = idempotencyRepository.tryClaim(userId, idempotencyKey, requestHash, "BUY");
            if (claimed == 0) {
                return replayOrConflict(userId, idempotencyKey, requestHash, "BUY");
            }
        }

        BigDecimal totalCost = price.multiply(quantity).setScale(2, RoundingMode.HALF_UP);

        Portfolio portfolio = portfolioRepository.lockByUserId(userId)
                .orElseThrow(() -> new ApiException(400, "POSITION_NOT_FOUND", "Portfolio not found"));

        Wallet wallet = walletRepository.findByUserId(userId)
                .orElseThrow(() -> new ApiException(400, "POSITION_NOT_FOUND", "Wallet not found"));

        if (wallet.getCashBalance() == null || wallet.getCashBalance().compareTo(totalCost) < 0) {
            throw new ApiException(400, "INSUFFICIENT_FUNDS", "Insufficient funds");
        }

        Optional<Position> existing = positionRepository
                .findByPortfolioIdAndSymbol(portfolio.getId(), symbol);
        BigDecimal oldQty = existing.map(Position::getQuantity)
                .filter(q -> q != null)
                .orElse(BigDecimal.ZERO);
        BigDecimal oldCost = existing.map(Position::getAverageCost)
                .filter(c -> c != null)
                .orElse(BigDecimal.ZERO);
        BigDecimal newQty = oldQty.add(quantity);
        BigDecimal newAvgCost = oldQty.signum() == 0
                ? price
                : oldCost.multiply(oldQty).add(price.multiply(quantity))
                        .divide(newQty, 2, RoundingMode.HALF_UP);

        Position position = existing.orElseGet(() -> {
            Position p = new Position();
            p.setPortfolioId(portfolio.getId());
            p.setSymbol(symbol);
            return p;
        });
        position.setQuantity(newQty);
        position.setAverageCost(newAvgCost);

        wallet.setCashBalance(wallet.getCashBalance().subtract(totalCost));

        walletRepository.save(wallet);
        positionRepository.save(position);
        transactionRepository.save(transaction(userId, symbol, "BUY", quantity, price, totalCost));

        String body = serialize(Map.of(
                "symbol", symbol,
                "quantity", quantity,
                "price", price,
                "totalCost", totalCost,
                "remainingBalance", wallet.getCashBalance()));

        completeClaim(userId, idempotencyKey, body);
        return new TradeResult(200, body, false);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED, rollbackFor = Exception.class)
    public TradeResult applySell(UUID userId, String symbol, BigDecimal quantity,
                                 BigDecimal price, String idempotencyKey, String requestHash) {
        setLockTimeout();

        if (idempotencyKey != null) {
            int claimed = idempotencyRepository.tryClaim(userId, idempotencyKey, requestHash, "SELL");
            if (claimed == 0) {
                return replayOrConflict(userId, idempotencyKey, requestHash, "SELL");
            }
        }

        BigDecimal totalProceeds = price.multiply(quantity).setScale(2, RoundingMode.HALF_UP);

        Portfolio portfolio = portfolioRepository.lockByUserId(userId)
                .orElseThrow(() -> new ApiException(400, "POSITION_NOT_FOUND", "Portfolio not found"));

        Position position = positionRepository
                .findByPortfolioIdAndSymbol(portfolio.getId(), symbol)
                .orElseThrow(() -> new ApiException(400, "POSITION_NOT_FOUND", "Position not found"));

        if (position.getQuantity() == null || position.getQuantity().compareTo(quantity) < 0) {
            throw new ApiException(400, "INSUFFICIENT_SHARES", "Insufficient shares");
        }

        Wallet wallet = walletRepository.findByUserId(userId)
                .orElseThrow(() -> new ApiException(400, "POSITION_NOT_FOUND", "Wallet not found"));

        BigDecimal newQuantity = position.getQuantity().subtract(quantity);
        if (newQuantity.signum() == 0) {
            positionRepository.delete(position);
        } else {
            position.setQuantity(newQuantity);
            positionRepository.save(position);
        }

        wallet.setCashBalance(wallet.getCashBalance().add(totalProceeds));
        walletRepository.save(wallet);
        transactionRepository.save(transaction(userId, symbol, "SELL", quantity, price, totalProceeds));

        String body = serialize(Map.of(
                "symbol", symbol,
                "quantity", quantity,
                "price", price,
                "totalProceeds", totalProceeds,
                "remainingBalance", wallet.getCashBalance()));

        completeClaim(userId, idempotencyKey, body);
        return new TradeResult(200, body, false);
    }

    private void setLockTimeout() {
        entityManager.createNativeQuery("SELECT set_config('lock_timeout', :timeout, true)")
                .setParameter("timeout", lockTimeout)
                .getSingleResult();
    }

    private TradeResult replayOrConflict(UUID userId, String key, String requestHash, String operation) {
        TradeIdempotency row = idempotencyRepository
                .findByUserIdAndIdempotencyKey(userId, key)
                .orElseThrow(() -> new ApiException(409, "IDEMPOTENCY_CONFLICT",
                        "Idempotency key is already in use"));
        if (!operation.equals(row.getOperation())
                || !requestHash.equals(row.getRequestHash())
                || row.getResponseBody() == null) {
            throw new ApiException(409, "IDEMPOTENCY_CONFLICT",
                    "Idempotency key was already used for a different trade");
        }
        return new TradeResult(200, row.getResponseBody(), true);
    }

    private void completeClaim(UUID userId, String idempotencyKey, String body) {
        if (idempotencyKey == null) {
            return;
        }
        int updated = idempotencyRepository.complete(userId, idempotencyKey, 200, body);
        if (updated != 1) {
            throw new ApiException(500, "INTERNAL_ERROR", "Could not complete idempotency record");
        }
    }

    private String serialize(Object response) {
        try {
            return objectMapper.writeValueAsString(response);
        } catch (JsonProcessingException e) {
            throw new ApiException(500, "INTERNAL_ERROR", "Could not serialize trade response");
        }
    }

    private Transaction transaction(UUID userId, String symbol, String type,
                                    BigDecimal quantity, BigDecimal price, BigDecimal totalAmount) {
        Transaction tx = new Transaction();
        tx.setUserId(userId);
        tx.setSymbol(symbol);
        tx.setTransactionType(type);
        tx.setQuantity(quantity);
        tx.setPrice(price);
        tx.setTotalAmount(totalAmount);
        return tx;
    }
}
