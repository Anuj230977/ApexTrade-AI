package com.apextrade.repository;

import com.apextrade.entity.TradeIdempotency;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.Optional;
import java.util.UUID;

public interface TradeIdempotencyRepository extends JpaRepository<TradeIdempotency, UUID> {

    Optional<TradeIdempotency> findByUserIdAndIdempotencyKey(UUID userId, String idempotencyKey);

    @Modifying
    @Query(value = """
            INSERT INTO trade_idempotency (user_id, idempotency_key, request_hash, operation)
            VALUES (:userId, :key, :hash, :operation)
            ON CONFLICT (user_id, idempotency_key) DO NOTHING
            """, nativeQuery = true)
    int tryClaim(@Param("userId") UUID userId,
                 @Param("key") String key,
                 @Param("hash") String hash,
                 @Param("operation") String operation);

    @Modifying
    @Query("""
            update TradeIdempotency t
               set t.responseStatus = :status,
                   t.responseBody = :body
             where t.userId = :userId
               and t.idempotencyKey = :key
            """)
    int complete(@Param("userId") UUID userId,
                 @Param("key") String key,
                 @Param("status") int status,
                 @Param("body") String body);
}
