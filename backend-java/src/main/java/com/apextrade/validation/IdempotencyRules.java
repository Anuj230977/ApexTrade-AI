package com.apextrade.validation;

import com.apextrade.exception.ApiException;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.regex.Pattern;

public final class IdempotencyRules {

    private static final Pattern KEY_PATTERN = Pattern.compile("^[A-Za-z0-9._~-]{1,100}$");

    private IdempotencyRules() {}

    /**
     * Returns the validated key, or {@code null} when the header is absent.
     * A blank, oversized, or invalid-character key is rejected.
     */
    public static String validateKey(String key) {
        if (key == null) {
            return null;
        }
        if (!KEY_PATTERN.matcher(key).matches()) {
            throw new ApiException(400, "INVALID_IDEMPOTENCY_KEY",
                    "Idempotency-Key must be 1 to 100 characters of A-Z, a-z, 0-9, dot, underscore, tilde, or hyphen");
        }
        return key;
    }

    public static String canonicalHash(String operation, String normalizedSymbol, BigDecimal quantity) {
        String payload = "v1\n" + operation + "\n" + normalizedSymbol + "\n"
                + quantity.stripTrailingZeros().toPlainString();
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest(payload.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is unavailable", e);
        }
    }
}
