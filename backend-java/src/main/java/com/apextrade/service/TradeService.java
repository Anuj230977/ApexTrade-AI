package com.apextrade.service;

import com.apextrade.dto.TradeResult;
import com.apextrade.entity.TradeIdempotency;
import com.apextrade.exception.ApiException;
import com.apextrade.repository.TradeIdempotencyRepository;
import com.apextrade.validation.IdempotencyRules;
import com.apextrade.validation.TradeRules;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Non-transactional trade orchestrator. Market data is fetched before entering the write
 * transaction in {@link TradeExecutionService}, so no JDBC connection is held during HTTP.
 */
@Service
public class TradeService {

    private final TradeExecutionService executionService;
    private final TradeIdempotencyRepository idempotencyRepository;
    private final RestTemplate restTemplate;

    @Value("${python.service.url}")
    private String pythonServiceUrl;

    public TradeService(TradeExecutionService executionService,
                        TradeIdempotencyRepository idempotencyRepository,
                        RestTemplate restTemplate) {
        this.executionService = executionService;
        this.idempotencyRepository = idempotencyRepository;
        this.restTemplate = restTemplate;
    }

    private BigDecimal fetchPrice(String symbol) {
        String url = pythonServiceUrl + "/price/" + symbol;
        try {
            Map<?, ?> response = restTemplate.getForObject(url, Map.class);
            if (response == null) {
                throw new ApiException(503, "UPSTREAM_INVALID_PRICE", "Market price is unavailable");
            }
            return TradeRules.validatePrice(response.get("price"));
        } catch (RestClientException e) {
            throw new ApiException(503, "UPSTREAM_UNAVAILABLE", "Market price service is unavailable");
        }
    }

    public TradeResult buy(UUID userId, String symbol, BigDecimal quantity) {
        return buy(userId, symbol, quantity, null);
    }

    public TradeResult buy(UUID userId, String symbol, BigDecimal quantity, String idempotencyKey) {
        return execute("BUY", userId, symbol, quantity, idempotencyKey);
    }

    public TradeResult sell(UUID userId, String symbol, BigDecimal quantity) {
        return sell(userId, symbol, quantity, null);
    }

    public TradeResult sell(UUID userId, String symbol, BigDecimal quantity, String idempotencyKey) {
        return execute("SELL", userId, symbol, quantity, idempotencyKey);
    }

    private TradeResult execute(String operation, UUID userId, String symbol,
                                BigDecimal quantity, String idempotencyKey) {
        String normalizedSymbol = TradeRules.normalizeSymbol(symbol);
        TradeRules.validateQuantity(quantity);
        String key = IdempotencyRules.validateKey(idempotencyKey);
        String requestHash = key == null ? null
                : IdempotencyRules.canonicalHash(operation, normalizedSymbol, quantity);

        if (key != null) {
            Optional<TradeResult> replay = findReplay(userId, key, requestHash, operation);
            if (replay.isPresent()) {
                return replay.get();
            }
        }

        BigDecimal price;
        try {
            price = fetchPrice(normalizedSymbol);
        } catch (ApiException e) {
            if (key != null) {
                Optional<TradeResult> replay = findReplay(userId, key, requestHash, operation);
                if (replay.isPresent()) {
                    return replay.get();
                }
            }
            throw e;
        }

        if ("BUY".equals(operation)) {
            return executionService.applyBuy(userId, normalizedSymbol, quantity, price, key, requestHash);
        }
        return executionService.applySell(userId, normalizedSymbol, quantity, price, key, requestHash);
    }

    private Optional<TradeResult> findReplay(UUID userId, String key, String requestHash, String operation) {
        Optional<TradeIdempotency> found = idempotencyRepository
                .findByUserIdAndIdempotencyKey(userId, key);
        if (found.isEmpty()) {
            return Optional.empty();
        }
        TradeIdempotency row = found.get();
        if (!operation.equals(row.getOperation())
                || !requestHash.equals(row.getRequestHash())
                || row.getResponseBody() == null) {
            throw new ApiException(409, "IDEMPOTENCY_CONFLICT",
                    "Idempotency key was already used for a different trade");
        }
        return Optional.of(new TradeResult(200, row.getResponseBody(), true));
    }
}
