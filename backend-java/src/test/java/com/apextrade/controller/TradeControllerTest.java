package com.apextrade.controller;

import com.apextrade.dto.TradeResult;
import com.apextrade.exception.GlobalExceptionHandler;
import com.apextrade.service.TradeService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.math.BigDecimal;
import java.util.UUID;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class TradeControllerTest {

    private TradeService tradeService;
    private MockMvc mockMvc;
    private final UUID userId = UUID.randomUUID();
    private final String body = "{\"symbol\":\"AAPL\",\"quantity\":1}";

    @BeforeEach
    void setup() {
        tradeService = mock(TradeService.class);
        mockMvc = MockMvcBuilders.standaloneSetup(new TradeController(tradeService))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(userId, null));
    }

    @AfterEach
    void clearContext() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void absentHeaderCallsServiceWithNullKey() throws Exception {
        when(tradeService.buy(userId, "AAPL", new BigDecimal("1"), null))
                .thenReturn(new TradeResult(200, "{\"ok\":true}", false));

        mockMvc.perform(post("/api/trade/buy").contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                .andExpect(content().json("{\"ok\":true}"));

        verify(tradeService).buy(userId, "AAPL", new BigDecimal("1"), null);
    }

    @Test
    void validHeaderPassesThrough() throws Exception {
        when(tradeService.sell(userId, "AAPL", new BigDecimal("1"), "key-1"))
                .thenReturn(new TradeResult(200, "{}", false));

        mockMvc.perform(post("/api/trade/sell")
                        .header("Idempotency-Key", "key-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk());

        verify(tradeService).sell(userId, "AAPL", new BigDecimal("1"), "key-1");
    }

    @Test
    void duplicateHeaderReturnsInvalidIdempotencyKey() throws Exception {
        mockMvc.perform(post("/api/trade/buy")
                        .header("Idempotency-Key", "one", "two")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_IDEMPOTENCY_KEY"));

        verifyNoInteractions(tradeService);
    }

    @Test
    void replaySetsReplayedHeaderAndStoredBody() throws Exception {
        when(tradeService.buy(userId, "AAPL", new BigDecimal("1"), "key-1"))
                .thenReturn(new TradeResult(200, "{\"replay\":true}", true));

        mockMvc.perform(post("/api/trade/buy")
                        .header("Idempotency-Key", "key-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andExpect(header().string("Idempotency-Replayed", "true"))
                .andExpect(content().json("{\"replay\":true}"));
    }
}
