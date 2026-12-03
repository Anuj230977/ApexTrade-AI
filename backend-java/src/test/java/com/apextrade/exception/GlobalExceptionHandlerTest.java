package com.apextrade.exception;

import org.junit.jupiter.api.Test;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockHttpServletRequest;

import static org.junit.jupiter.api.Assertions.*;

class GlobalExceptionHandlerTest {

    private final GlobalExceptionHandler handler = new GlobalExceptionHandler();
    private final MockHttpServletRequest request = new MockHttpServletRequest("POST", "/api/trade/buy");

    @Test
    void pessimisticLockFailureMapsToTradeConflict() {
        ResponseEntity<ErrorResponse> response = handler.handleLockConflict(
                new PessimisticLockingFailureException("timeout"), request);

        assertEquals(409, response.getStatusCode().value());
        assertEquals("TRADE_CONFLICT", response.getBody().code());
    }

    @Test
    void deadlockSubclassIsCoveredByParentHandler() {
        ResponseEntity<ErrorResponse> response = handler.handleLockConflict(
                new CannotAcquireLockException("deadlock"), request);

        assertEquals(409, response.getStatusCode().value());
        assertEquals("TRADE_CONFLICT", response.getBody().code());
    }

    @Test
    void queryTimeoutMapsToTradeConflict() {
        ResponseEntity<ErrorResponse> response = handler.handleQueryTimeout(
                new QueryTimeoutException("cancelled"), request);

        assertEquals(409, response.getStatusCode().value());
        assertEquals("TRADE_CONFLICT", response.getBody().code());
    }

    @Test
    void existingApiExceptionMappingIsUnchanged() {
        ResponseEntity<ErrorResponse> response = handler.handleApiException(
                new ApiException(400, "INVALID_QUANTITY", "bad"), request);

        assertEquals(400, response.getStatusCode().value());
        assertEquals("INVALID_QUANTITY", response.getBody().code());
    }
}
