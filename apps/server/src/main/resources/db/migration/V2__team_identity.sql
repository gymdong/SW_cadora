-- 팀 데이터만 서버에 저장한다. 개인 워크스페이스와 로컬 경로는 포함하지 않는다.
CREATE TABLE users (
    id VARCHAR(64) NOT NULL,
    github_id VARCHAR(64) NULL,
    display_name TEXT NOT NULL,
    avatar_url VARCHAR(2048) NULL,
    created_at DATETIME(6) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_users_github_id (github_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE workspaces (
    id VARCHAR(64) NOT NULL,
    name VARCHAR(100) NOT NULL,
    type VARCHAR(20) NOT NULL,
    config_version INT NOT NULL DEFAULT 0,
    state_revision BIGINT NOT NULL DEFAULT 0,
    last_event_seq BIGINT NOT NULL DEFAULT 0,
    deleted_event_seq BIGINT NOT NULL DEFAULT 0,
    discord_url VARCHAR(2048) NULL,
    created_at DATETIME(6) NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT chk_workspace_type CHECK (type IN ('DEV_TEAM', 'ASSIGNMENT', 'CONTEST', 'CUSTOM')),
    CONSTRAINT chk_workspace_versions CHECK (config_version >= 0 AND state_revision >= 0 AND last_event_seq >= 0 AND deleted_event_seq >= 0 AND deleted_event_seq <= last_event_seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE memberships (
    workspace_id VARCHAR(64) NOT NULL,
    user_id VARCHAR(64) NOT NULL,
    role VARCHAR(10) NOT NULL,
    share_task_title BOOLEAN NOT NULL DEFAULT TRUE,
    applied_version INT NOT NULL DEFAULT 0,
    onboarding JSON NULL,
    joined_at DATETIME(6) NOT NULL,
    PRIMARY KEY (workspace_id, user_id),
    KEY idx_memberships_user (user_id),
    CONSTRAINT fk_membership_workspace FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
    CONSTRAINT fk_membership_user FOREIGN KEY (user_id) REFERENCES users(id),
    CONSTRAINT chk_membership_role CHECK (role IN ('LEADER', 'MEMBER', 'VIEWER')),
    CONSTRAINT chk_membership_applied_version CHECK (applied_version >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE config_versions (
    workspace_id VARCHAR(64) NOT NULL,
    version INT NOT NULL,
    config JSON NOT NULL,
    author_id VARCHAR(64) NOT NULL,
    summary MEDIUMTEXT NOT NULL,
    created_at DATETIME(6) NOT NULL,
    PRIMARY KEY (workspace_id, version),
    KEY idx_config_author (author_id),
    CONSTRAINT fk_config_workspace FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
    CONSTRAINT fk_config_author FOREIGN KEY (author_id) REFERENCES users(id),
    CONSTRAINT chk_config_version CHECK (version > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE invites (
    id VARCHAR(64) NOT NULL,
    workspace_id VARCHAR(64) NOT NULL,
    code_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    role VARCHAR(10) NOT NULL,
    created_by VARCHAR(64) NOT NULL,
    created_at DATETIME(6) NOT NULL,
    expires_at DATETIME(6) NOT NULL,
    accepted_by VARCHAR(64) NULL,
    accepted_at DATETIME(6) NULL,
    revoked_at DATETIME(6) NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_invites_code_hash (code_hash),
    KEY idx_invites_workspace (workspace_id, expires_at),
    CONSTRAINT fk_invite_workspace FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
    CONSTRAINT fk_invite_creator FOREIGN KEY (created_by) REFERENCES users(id),
    CONSTRAINT fk_invite_accepter FOREIGN KEY (accepted_by) REFERENCES users(id),
    CONSTRAINT chk_invite_role CHECK (role IN ('MEMBER', 'VIEWER')),
    CONSTRAINT chk_invite_acceptance CHECK ((accepted_by IS NULL AND accepted_at IS NULL) OR (accepted_by IS NOT NULL AND accepted_at IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE refresh_sessions (
    id VARCHAR(64) NOT NULL,
    user_id VARCHAR(64) NOT NULL,
    token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    family_id VARCHAR(64) NOT NULL,
    expires_at DATETIME(6) NOT NULL,
    revoked_at DATETIME(6) NULL,
    created_at DATETIME(6) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_refresh_token_hash (token_hash),
    KEY idx_refresh_family (family_id),
    KEY idx_refresh_user (user_id),
    CONSTRAINT fk_refresh_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;
