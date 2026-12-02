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
