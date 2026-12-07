CREATE TABLE alerts (
    id VARCHAR(64) NOT NULL PRIMARY KEY,
    workspace_id VARCHAR(64) NOT NULL,
    recipient_id VARCHAR(64) NOT NULL,
    alert_key_hash BINARY(32) NOT NULL,
    alert_key MEDIUMTEXT NOT NULL,
    payload JSON NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'new',
    feedback BOOLEAN NULL,
    feedback_note MEDIUMTEXT NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    UNIQUE KEY uq_alert_recipient_key (workspace_id,recipient_id,alert_key_hash),
    KEY idx_alert_expiry (workspace_id,recipient_id,created_at),
    KEY idx_alert_cleanup (created_at,workspace_id),
    CONSTRAINT fk_alert_workspace FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
    CONSTRAINT fk_alert_recipient FOREIGN KEY (recipient_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;
CREATE TABLE alert_evidence (
    alert_id VARCHAR(64) NOT NULL,
    event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    event_seq BIGINT NOT NULL,
    event JSON NOT NULL,
    PRIMARY KEY (alert_id,event_id),
    CONSTRAINT fk_evidence_alert FOREIGN KEY (alert_id) REFERENCES alerts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;
