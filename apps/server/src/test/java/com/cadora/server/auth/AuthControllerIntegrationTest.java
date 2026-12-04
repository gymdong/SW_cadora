package com.cadora.server.auth;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.transaction.PlatformTransactionManager;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
@EnabledIfEnvironmentVariable(named = "CADORA_MYSQL_TEST", matches = "true")
class AuthControllerIntegrationTest {
    @Autowired JdbcTemplate jdbc;
    @Autowired PlatformTransactionManager manager;
    private static final String KEY = "test-only-signing-key-at-least-32-bytes";

    @Test void loginRefreshReuseAndLogout() {
        var controller = new AuthController(jdbc, manager, new MockEnvironment(), KEY, true);
        var loginResponse = controller.devLogin(new AuthController.LoginRequest("Test user"));
        assertThat(loginResponse.getStatusCode()).isEqualTo(HttpStatus.OK);
        var login = (AuthController.Login) loginResponse.getBody();
        assertThat(login.user().id()).matches("c[a-z0-9]{24}");
        try {
            assertThat(controller.me("Bearer " + login.accessToken()).getStatusCode()).isEqualTo(HttpStatus.OK);
            var rotated = (AuthController.TokenPair) controller.refresh(new AuthController.TokenRequest(login.refreshToken())).getBody();
            assertThat(controller.refresh(new AuthController.TokenRequest(login.refreshToken())).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
            assertThat(controller.refresh(new AuthController.TokenRequest(rotated.refreshToken())).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
            var fresh = (AuthController.Login) controller.devLogin(new AuthController.LoginRequest("Second user")).getBody();
            try {
                assertThat(controller.logout("Bearer " + login.accessToken(), new AuthController.TokenRequest(fresh.refreshToken())).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
                assertThat(controller.logout("Bearer " + fresh.accessToken(), new AuthController.TokenRequest(fresh.refreshToken())).getStatusCode()).isEqualTo(HttpStatus.NO_CONTENT);
                assertThat(controller.refresh(new AuthController.TokenRequest(fresh.refreshToken())).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
            } finally { deleteUser(fresh.user().id()); }
        } finally { deleteUser(login.user().id()); }
    }

    @Test void deviceStartExplainsMissingClientId() {
        var response = new AuthController(jdbc, manager, new MockEnvironment(), KEY, false).device(new tools.jackson.databind.json.JsonMapper().readTree("{}"), new org.springframework.mock.web.MockHttpServletRequest());
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        assertThat(String.valueOf(response.getBody())).contains("provider_unavailable").contains("not_configured");
    }

    @Test void refreshEndsSessionsOfAccountsOutsideTheAllowlist() {
        var env = new MockEnvironment().withProperty("cadora.auth.allowed-github-ids", " 1, 2 ");
        var controller = new AuthController(jdbc, manager, env, KEY, false);
        var clock = java.time.Clock.systemUTC();
        var sessions = new RefreshSessions(jdbc, new org.springframework.transaction.support.TransactionTemplate(manager), new TokenService(KEY.getBytes(java.nio.charset.StandardCharsets.UTF_8), clock), clock);
        String allowed = java.util.UUID.randomUUID().toString(), removed = java.util.UUID.randomUUID().toString();
        jdbc.update("INSERT INTO users(id,github_id,display_name,created_at) VALUES(?,?,?,UTC_TIMESTAMP(6))", allowed, "1", "allowed");
        jdbc.update("INSERT INTO users(id,github_id,display_name,created_at) VALUES(?,?,?,UTC_TIMESTAMP(6))", removed, "3", "removed");
        try {
            assertThat(controller.refresh(new AuthController.TokenRequest(sessions.create(allowed).token())).getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(controller.refresh(new AuthController.TokenRequest(sessions.create(removed).token())).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM refresh_sessions WHERE user_id=? AND revoked_at IS NULL", Integer.class, removed)).isZero();
        } finally { deleteUser(allowed); deleteUser(removed); }
        assertThat(AuthController.githubIds("")).isEmpty();
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> AuthController.githubIds("alice")).isInstanceOf(IllegalStateException.class);
    }

    @Test void productionAndDefaultDisableDevLogin() {
        var prod = new MockEnvironment().withProperty("NODE_ENV", "production");
        assertThat(new AuthController(jdbc, manager, prod, KEY, true).devLogin(new AuthController.LoginRequest("user")).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        var profile = new MockEnvironment();
        profile.setActiveProfiles("production");
        assertThat(new AuthController(jdbc, manager, profile, KEY, true).devLogin(new AuthController.LoginRequest("user")).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(new AuthController(jdbc, manager, new MockEnvironment(), KEY, false).devLogin(new AuthController.LoginRequest("user")).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    private void deleteUser(String id) {
        jdbc.update("DELETE FROM refresh_sessions WHERE user_id=?", id);
        jdbc.update("DELETE FROM users WHERE id=?", id);
    }
}
