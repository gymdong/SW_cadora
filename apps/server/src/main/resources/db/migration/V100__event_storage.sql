CREATE TABLE event_deduplication (
    event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    workspace_id VARCHAR(64) NOT NULL,
    user_id VARCHAR(64) NOT NULL,
    seq BIGINT NOT NULL,
    content_hash BINARY(32) NOT NULL,
    received_at DATETIME(6) NOT NULL,
    KEY idx_dedup_expiry (received_at),
    CONSTRAINT fk_dedup_workspace FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE team_events (
    workspace_id VARCHAR(64) NOT NULL,
    seq BIGINT NOT NULL,
    state_revision BIGINT NOT NULL,
    event JSON NOT NULL,
    received_at DATETIME(6) NOT NULL,
    PRIMARY KEY (workspace_id, seq),
    KEY idx_event_expiry (workspace_id, received_at),
    CONSTRAINT fk_event_workspace FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;
