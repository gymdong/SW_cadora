-- 액세스 토큰마다 "세션 계열에 살아 있는 토큰이 있는가"를 확인하므로 (family_id, revoked_at)으로 찾는다.
-- 기존 idx_refresh_family(family_id)는 새 색인의 앞부분과 같아 지운다.
ALTER TABLE refresh_sessions
    ADD INDEX idx_refresh_family_active (family_id, revoked_at),
    DROP INDEX idx_refresh_family;
