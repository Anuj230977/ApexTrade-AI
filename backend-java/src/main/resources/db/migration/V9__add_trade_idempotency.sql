CREATE TABLE trade_idempotency (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    idempotency_key VARCHAR(100) NOT NULL,
    request_hash VARCHAR(64) NOT NULL,
    operation VARCHAR(4) NOT NULL,
    response_status INTEGER,
    response_body TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_trade_idem_user
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT uq_trade_idem_user_key
        UNIQUE (user_id, idempotency_key),
    CONSTRAINT chk_trade_idem_key_format
        CHECK (idempotency_key ~ '^[A-Za-z0-9._~-]{1,100}$'),
    CONSTRAINT chk_trade_idem_hash_format
        CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT chk_trade_idem_operation
        CHECK (operation IN ('BUY', 'SELL')),
    CONSTRAINT chk_trade_idem_response_pair
        CHECK ((response_status IS NULL) = (response_body IS NULL)),
    CONSTRAINT chk_trade_idem_response_status
        CHECK (response_status IS NULL OR response_status = 200)
);

CREATE INDEX idx_trade_idem_created_at ON trade_idempotency (created_at);
