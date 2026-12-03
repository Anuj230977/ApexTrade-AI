package com.apextrade.controller;

import com.apextrade.dto.TradeRequest;
import com.apextrade.dto.TradeResult;
import com.apextrade.exception.ApiException;
import com.apextrade.service.TradeService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.bind.annotation.*;

import java.util.Enumeration;
import java.util.UUID;

@RestController
@RequestMapping("/api/trade")
public class TradeController {

    private final TradeService tradeService;

    public TradeController(TradeService tradeService) {
        this.tradeService = tradeService;
    }

    @PostMapping("/buy")
    public ResponseEntity<String> buy(@Valid @RequestBody TradeRequest request, HttpServletRequest http) {
        UUID userId = currentUserId();
        TradeResult result = tradeService.buy(userId, request.getSymbol(), request.getQuantity(),
                singleIdempotencyKey(http));
        return toResponse(result);
    }

    @PostMapping("/sell")
    public ResponseEntity<String> sell(@Valid @RequestBody TradeRequest request, HttpServletRequest http) {
        UUID userId = currentUserId();
        TradeResult result = tradeService.sell(userId, request.getSymbol(), request.getQuantity(),
                singleIdempotencyKey(http));
        return toResponse(result);
    }

    private UUID currentUserId() {
        return (UUID) SecurityContextHolder.getContext().getAuthentication().getPrincipal();
    }

    private String singleIdempotencyKey(HttpServletRequest request) {
        Enumeration<String> values = request.getHeaders("Idempotency-Key");
        if (values == null || !values.hasMoreElements()) {
            return null;
        }
        String key = values.nextElement();
        if (values.hasMoreElements()) {
            throw new ApiException(400, "INVALID_IDEMPOTENCY_KEY",
                    "Idempotency-Key must be sent at most once");
        }
        return key;
    }

    private ResponseEntity<String> toResponse(TradeResult result) {
        ResponseEntity.BodyBuilder builder = ResponseEntity.status(result.status())
                .contentType(MediaType.APPLICATION_JSON);
        if (result.replayed()) {
            builder.header("Idempotency-Replayed", "true");
        }
        return builder.body(result.body());
    }
}
