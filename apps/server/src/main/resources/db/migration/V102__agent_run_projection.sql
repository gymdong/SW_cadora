CREATE TABLE agent_runs (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    workspace_id VARCHAR(64) NOT NULL,
    user_id VARCHAR(64) NOT NULL,
    tool VARCHAR(20) NOT NULL,
    task_title MEDIUMTEXT NULL,
    branch MEDIUMTEXT NOT NULL,
    run_status VARCHAR(16) NOT NULL,
    agent_status VARCHAR(16) NOT NULL DEFAULT 'unknown',
    status_source VARCHAR(16) NULL,
    observe_level VARCHAR(16) NOT NULL,
    last_activity_at VARCHAR(48) NULL,
    last_event_seq BIGINT NOT NULL,
    KEY idx_run_workspace_status (workspace_id, run_status),
    CONSTRAINT fk_run_workspace FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
    CONSTRAINT fk_run_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;
