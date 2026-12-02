package com.cadora.server;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.UncategorizedSQLException;
import org.springframework.transaction.annotation.Transactional;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
@EnabledIfEnvironmentVariable(named = "CADORA_MYSQL_TEST", matches = "true")
@Transactional
class TeamMigrationIntegrationTest {
    @Autowired JdbcTemplate jdbc;

    @Test
    void migrationEnforcesTeamMembershipAndInviteBoundaries() {
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM flyway_schema_history WHERE version='2' AND success=1", Integer.class)).isEqualTo(1);
        jdbc.update("INSERT INTO users(id,display_name,created_at) VALUES('user-test','User',UTC_TIMESTAMP(6))");
        jdbc.update("INSERT INTO workspaces(id,name,type,created_at) VALUES('workspace-test','Team','DEV_TEAM',UTC_TIMESTAMP(6))");
        jdbc.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES('workspace-test','user-test','LEADER',UTC_TIMESTAMP(6))");
        assertThatThrownBy(() -> jdbc.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES('workspace-test','user-test','MEMBER',UTC_TIMESTAMP(6))")).isInstanceOf(DataIntegrityViolationException.class);
        assertThatThrownBy(() -> jdbc.update("INSERT INTO invites(id,workspace_id,code_hash,role,created_by,created_at,expires_at) VALUES('invite-test','workspace-test',?,'LEADER','user-test',UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))", "a".repeat(64)))
            .isInstanceOf(UncategorizedSQLException.class)
            .satisfies(error -> assertThat(((UncategorizedSQLException) error).getSQLException().getErrorCode()).isEqualTo(3819));
        assertThatThrownBy(() -> jdbc.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES('workspace-test','unknown-user','MEMBER',UTC_TIMESTAMP(6))")).isInstanceOf(DataIntegrityViolationException.class);
    }
}
