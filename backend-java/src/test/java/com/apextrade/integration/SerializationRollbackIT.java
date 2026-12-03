package com.apextrade.integration;

import com.apextrade.exception.ApiException;
import com.apextrade.service.TradeService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.mock.mockito.SpyBean;

import java.math.BigDecimal;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;

class SerializationRollbackIT extends AbstractPostgresIT {

    @Autowired TradeService tradeService;

    @SpyBean ObjectMapper objectMapper;

    @Test
    void serializationFailureRollsBackTradeAndClaim() throws Exception {
        doThrow(new JsonProcessingException("boom") {})
                .when(objectMapper).writeValueAsString(any());
        UUID userId = createUser("1000.00");

        ApiException exception = assertThrows(ApiException.class,
                () -> tradeService.buy(userId, "AAPL", BigDecimal.ONE, "key-1"));

        assertEquals(500, exception.getStatus());
        assertEquals("INTERNAL_ERROR", exception.getCode());
        assertEquals(new BigDecimal("1000.00"), walletOf(userId).getCashBalance());
        assertEquals(0, transactionCount(userId));
        assertTrue(positionRepository.findByPortfolioId(
                portfolioRepository.findByUserId(userId).orElseThrow().getId()).isEmpty());
        assertTrue(idempotencyRepository.findAll().isEmpty());
    }
}
