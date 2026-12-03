package com.apextrade.validation;

import com.apextrade.exception.ApiException;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;

import static org.junit.jupiter.api.Assertions.*;

class IdempotencyRulesTest {

    @Test
    void absentKeyIsAllowed() {
        assertNull(IdempotencyRules.validateKey(null));
    }

    @Test
    void validKeysAreReturnedUnchanged() {
        assertEquals("abc.DEF_123~x-y", IdempotencyRules.validateKey("abc.DEF_123~x-y"));
    }

    @Test
    void invalidKeysAreRejected() {
        for (String key : new String[]{"", " ", "has space", "a".repeat(101), "slash/", "ümlaut"}) {
            ApiException exception = assertThrows(ApiException.class,
                    () -> IdempotencyRules.validateKey(key), "key: " + key);
            assertEquals(400, exception.getStatus());
            assertEquals("INVALID_IDEMPOTENCY_KEY", exception.getCode());
        }
    }

    @Test
    void hashIgnoresQuantityScale() {
        assertEquals(
                IdempotencyRules.canonicalHash("BUY", "AAPL", new BigDecimal("1.25")),
                IdempotencyRules.canonicalHash("BUY", "AAPL", new BigDecimal("1.2500")));
    }

    @Test
    void hashDistinguishesOperationSymbolAndQuantity() {
        String base = IdempotencyRules.canonicalHash("BUY", "AAPL", BigDecimal.ONE);
        assertNotEquals(base, IdempotencyRules.canonicalHash("SELL", "AAPL", BigDecimal.ONE));
        assertNotEquals(base, IdempotencyRules.canonicalHash("BUY", "MSFT", BigDecimal.ONE));
        assertNotEquals(base, IdempotencyRules.canonicalHash("BUY", "AAPL", new BigDecimal("2")));
    }

    @Test
    void hashIsLowercaseSha256Hex() {
        String hash = IdempotencyRules.canonicalHash("BUY", "AAPL", BigDecimal.ONE);
        assertTrue(hash.matches("^[0-9a-f]{64}$"));
    }

    @Test
    void hashIsStableAcrossCalls() {
        assertEquals(
                IdempotencyRules.canonicalHash("SELL", "TSLA", new BigDecimal("0.5")),
                IdempotencyRules.canonicalHash("SELL", "TSLA", new BigDecimal("0.50")));
    }
}
