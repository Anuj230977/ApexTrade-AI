package com.apextrade.service;

import com.apextrade.dto.TradeResult;
import com.apextrade.entity.TradeIdempotency;
import com.apextrade.exception.ApiException;
import com.apextrade.repository.TradeIdempotencyRepository;
import com.apextrade.validation.IdempotencyRules;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestTemplate;

import java.lang.reflect.Field;
import java.math.BigDecimal;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class TradeServiceTest {

    private TradeExecutionService executionService;
    private TradeIdempotencyRepository idempotencyRepository;
    private RestTemplate restTemplate;
    private TradeService service;

    @BeforeEach
    void setup() throws Exception {
        executionService = mock(TradeExecutionService.class);
        idempotencyRepository = mock(TradeIdempotencyRepository.class);
        restTemplate = mock(RestTemplate.class);
        service = new TradeService(executionService, idempotencyRepository, restTemplate);
        Field field = TradeService.class.getDeclaredField("pythonServiceUrl");
        field.setAccessible(true);
        field.set(service, "http://market");
    }

    @Test
    void invalidBuyInputMakesNoRepositoryOrUpstreamCalls() {
        ApiException exception = assertThrows(ApiException.class,
                () -> service.buy(UUID.randomUUID(), "AAPL", BigDecimal.ZERO));

        assertEquals("INVALID_QUANTITY", exception.getCode());
        verifyNoInteractions(executionService, idempotencyRepository, restTemplate);
    }

    @Test
    void invalidSymbolMakesNoRepositoryOrUpstreamCalls() {
        ApiException exception = assertThrows(ApiException.class,
                () -> service.buy(UUID.randomUUID(), "aapl1", BigDecimal.ONE));

        assertEquals("INVALID_SYMBOL", exception.getCode());
        verifyNoInteractions(executionService, idempotencyRepository, restTemplate);
    }

    @Test
    void invalidIdempotencyKeyFailsBeforePriceFetch() {
        ApiException exception = assertThrows(ApiException.class,
                () -> service.buy(UUID.randomUUID(), "AAPL", BigDecimal.ONE, "bad key"));

        assertEquals("INVALID_IDEMPOTENCY_KEY", exception.getCode());
        verifyNoInteractions(executionService, idempotencyRepository, restTemplate);
    }

    @Test
    void fastPathReplaySkipsPriceFetchAndExecution() {
        UUID userId = UUID.randomUUID();
        String key = "key-1";
        String hash = IdempotencyRules.canonicalHash("BUY", "AAPL", new BigDecimal("1"));
        TradeIdempotency row = row(userId, key, hash, "BUY", "{\"symbol\":\"AAPL\"}");
        when(idempotencyRepository.findByUserIdAndIdempotencyKey(userId, key)).thenReturn(Optional.of(row));

        TradeResult result = service.buy(userId, " aapl ", new BigDecimal("1"), key);

        assertTrue(result.replayed());
        assertEquals("{\"symbol\":\"AAPL\"}", result.body());
        verifyNoInteractions(restTemplate, executionService);
    }

    @Test
    void fastPathHashMismatchReturnsIdempotencyConflict() {
        UUID userId = UUID.randomUUID();
        String key = "key-1";
        String otherHash = IdempotencyRules.canonicalHash("BUY", "AAPL", new BigDecimal("2"));
        TradeIdempotency row = row(userId, key, otherHash, "BUY", "{}");
        when(idempotencyRepository.findByUserIdAndIdempotencyKey(userId, key)).thenReturn(Optional.of(row));

        ApiException exception = assertThrows(ApiException.class,
                () -> service.buy(userId, "AAPL", new BigDecimal("1"), key));

        assertEquals(409, exception.getStatus());
        assertEquals("IDEMPOTENCY_CONFLICT", exception.getCode());
        verifyNoInteractions(restTemplate, executionService);
    }

    @Test
    void fastPathIncompleteRowReturnsIdempotencyConflict() {
        UUID userId = UUID.randomUUID();
        String key = "key-1";
        String hash = IdempotencyRules.canonicalHash("BUY", "AAPL", new BigDecimal("1"));
        TradeIdempotency row = row(userId, key, hash, "BUY", null);
        when(idempotencyRepository.findByUserIdAndIdempotencyKey(userId, key)).thenReturn(Optional.of(row));

        ApiException exception = assertThrows(ApiException.class,
                () -> service.buy(userId, "AAPL", new BigDecimal("1"), key));

        assertEquals("IDEMPOTENCY_CONFLICT", exception.getCode());
        verifyNoInteractions(restTemplate, executionService);
    }

    @Test
    void upstreamFailureRechecksIdempotencyAndReplaysCommittedWinner() {
        UUID userId = UUID.randomUUID();
        String key = "key-1";
        String hash = IdempotencyRules.canonicalHash("BUY", "AAPL", new BigDecimal("1"));
        TradeIdempotency row = row(userId, key, hash, "BUY", "{\"winner\":true}");
        when(idempotencyRepository.findByUserIdAndIdempotencyKey(userId, key))
                .thenReturn(Optional.empty(), Optional.of(row));
        when(restTemplate.getForObject(anyString(), eq(Map.class)))
                .thenThrow(new RestClientException("down"));

        TradeResult result = service.buy(userId, "AAPL", new BigDecimal("1"), key);

        assertTrue(result.replayed());
        assertEquals("{\"winner\":true}", result.body());
        verifyNoInteractions(executionService);
    }

    @Test
    void upstreamFailureWithoutWinnerPropagatesServiceUnavailable() {
        UUID userId = UUID.randomUUID();
        String key = "key-1";
        when(idempotencyRepository.findByUserIdAndIdempotencyKey(userId, key))
                .thenReturn(Optional.empty());
        when(restTemplate.getForObject(anyString(), eq(Map.class)))
                .thenThrow(new RestClientException("down"));

        ApiException exception = assertThrows(ApiException.class,
                () -> service.buy(userId, "AAPL", new BigDecimal("1"), key));

        assertEquals("UPSTREAM_UNAVAILABLE", exception.getCode());
        verifyNoInteractions(executionService);
    }

    @Test
    void priceIsFetchedBeforeExecution() {
        UUID userId = UUID.randomUUID();
        when(restTemplate.getForObject(anyString(), eq(Map.class)))
                .thenReturn(Map.of("price", "100.00"));
        when(executionService.applyBuy(eq(userId), eq("AAPL"), any(), any(), isNull(), isNull()))
                .thenReturn(new TradeResult(200, "{}", false));

        service.buy(userId, "AAPL", new BigDecimal("1"));

        InOrder order = inOrder(restTemplate, executionService);
        order.verify(restTemplate).getForObject(anyString(), eq(Map.class));
        order.verify(executionService).applyBuy(eq(userId), eq("AAPL"), any(), any(), isNull(), isNull());
    }

    @Test
    void threeArgOverloadDelegatesWithNullKey() {
        UUID userId = UUID.randomUUID();
        when(restTemplate.getForObject(anyString(), eq(Map.class)))
                .thenReturn(Map.of("price", "100.00"));
        when(executionService.applySell(eq(userId), eq("AAPL"), any(), any(), isNull(), isNull()))
                .thenReturn(new TradeResult(200, "{}", false));

        service.sell(userId, "AAPL", new BigDecimal("1"));

        verify(executionService).applySell(eq(userId), eq("AAPL"), any(), any(), isNull(), isNull());
        verifyNoInteractions(idempotencyRepository);
    }

    private TradeIdempotency row(UUID userId, String key, String hash, String operation, String body) {
        TradeIdempotency row = new TradeIdempotency();
        row.setUserId(userId);
        row.setIdempotencyKey(key);
        row.setRequestHash(hash);
        row.setOperation(operation);
        row.setResponseStatus(body == null ? null : 200);
        row.setResponseBody(body);
        return row;
    }
}
