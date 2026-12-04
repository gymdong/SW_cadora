package com.cadora.server;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
@EnabledIfEnvironmentVariable(named = "CADORA_MYSQL_TEST", matches = "true")
class MaintenanceIntegrationTest {
    @Autowired JdbcTemplate db;
    @Autowired Maintenance maintenance;
    private final String user = UUID.randomUUID().toString(), ws = UUID.randomUUID().toString();

    @BeforeEach void setup() {
        db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))", user, "test");
        db.update("INSERT INTO workspaces(id,name,type,config_version,created_at) VALUES(?,?,'DEV_TEAM',0,UTC_TIMESTAMP(6))", ws, "정리 점검");
    }
    @AfterEach void cleanup() {
        db.update("DELETE FROM workspaces WHERE id=?", ws);
        db.update("DELETE FROM refresh_sessions WHERE user_id=?", user);
        db.update("DELETE FROM users WHERE id=?", user);
    }
    private void session(String id, String expiresSql) {
        db.update("INSERT INTO refresh_sessions(id,user_id,token_hash,family_id,expires_at,created_at) VALUES(?,?,?,?," + expiresSql + ",UTC_TIMESTAMP(6))", id, user, (id + "0".repeat(64)).substring(0, 64), "family-" + id);
    }
    private void invite(String id, String expiresSql, String revokedSql, boolean accepted) {
        db.update("INSERT INTO invites(id,workspace_id,code_hash,role,created_by,created_at,expires_at,accepted_by,accepted_at,revoked_at) VALUES(?,?,?,'MEMBER',?,UTC_TIMESTAMP(6)," + expiresSql + ",?,?," + revokedSql + ")",
            id, ws, (id + "0".repeat(64)).substring(0, 64), user, accepted ? user : null, accepted ? java.time.LocalDateTime.now() : null);
    }
    private int count(String table, String id) { return db.queryForObject("SELECT COUNT(*) FROM " + table + " WHERE id=?", Integer.class, id); }

    @Test void purgeRemovesOnlyRowsNoLongerNeeded() {
        String tag = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        session("old" + tag, "UTC_TIMESTAMP(6) - INTERVAL 2 DAY");
        session("new" + tag, "UTC_TIMESTAMP(6) - INTERVAL 1 HOUR");
        session("live" + tag, "UTC_TIMESTAMP(6) + INTERVAL 10 DAY");
        invite("ie" + tag, "UTC_TIMESTAMP(6) - INTERVAL 31 DAY", "NULL", false);
        invite("ir" + tag, "UTC_TIMESTAMP(6) + INTERVAL 1 DAY", "UTC_TIMESTAMP(6) - INTERVAL 31 DAY", false);
        invite("iy" + tag, "UTC_TIMESTAMP(6) - INTERVAL 1 DAY", "NULL", false);
        invite("ia" + tag, "UTC_TIMESTAMP(6) - INTERVAL 40 DAY", "NULL", true);
        maintenance.purge();
        assertThat(count("refresh_sessions", "old" + tag)).isZero();
        assertThat(count("refresh_sessions", "new" + tag)).isOne();
        assertThat(count("refresh_sessions", "live" + tag)).isOne();
        assertThat(count("invites", "ie" + tag)).isZero();
        assertThat(count("invites", "ir" + tag)).isZero();
        assertThat(count("invites", "iy" + tag)).isOne();
        assertThat(count("invites", "ia" + tag)).isOne();
    }
}
