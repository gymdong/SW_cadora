package com.cadora.server.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** 기기 코드 발급 횟수 제한과 GitHub 계정 허용 목록. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
    "cadora.auth.signing-key=test-only-signing-key-at-least-32-bytes",
    "cadora.auth.github-client-id=mock-client",
    "cadora.auth.device-start-limit=2",
    "cadora.auth.allowed-github-ids=1,2"})
@Import(GithubDeviceLimitsHttpIntegrationTest.ProviderConfig.class)
@EnabledIfEnvironmentVariable(named = "CADORA_MYSQL_TEST", matches = "true")
class GithubDeviceLimitsHttpIntegrationTest {
    private static final String GITHUB_ID = "812736542";
    private static final JsonMapper JSON = new JsonMapper();
    @LocalServerPort int port;
    @Autowired JdbcTemplate db;
    @TestConfiguration static class ProviderConfig {
        @Bean GithubDeviceFlow.Provider githubProvider() {
            return new GithubDeviceFlow.Provider() {
                public JsonNode device(String id) { return JSON.readTree("{\"device_code\":\"limit-device\",\"user_code\":\"WXYZ\",\"verification_uri\":\"https://github.com/login/device\",\"interval\":1,\"expires_in\":60}"); }
                public JsonNode poll(String id, String code) { return JSON.readTree("{\"access_token\":\"mock-provider-token\"}"); }
                public JsonNode user(String token) { return JSON.readTree("{\"id\":" + GITHUB_ID + ",\"login\":\"outsider\",\"name\":\"" + "가".repeat(300) + "\",\"avatar_url\":null}"); }
            };
        }
    }
    private HttpResponse<String> post(String path, String body) throws Exception {
        var request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/v1" + path)).header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString(body)).build();
        return HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
    }

    @Test void unlistedAccountsCannotLogInAndStartsAreRateLimited() throws Exception {
        assertThat(post("/auth/github/device", "{}").statusCode()).isEqualTo(200);
        Thread.sleep(1100);
        var poll = post("/auth/github/poll", "{\"deviceCode\":\"limit-device\"}");
        assertThat(poll.statusCode()).isEqualTo(403);
        assertThat(JSON.readTree(poll.body()).get("error").get("code").asString()).isEqualTo("account_not_allowed");
        assertThat(db.queryForObject("SELECT COUNT(*) FROM users WHERE github_id=?", Integer.class, GITHUB_ID)).isZero();
        assertThat(post("/auth/github/device", "{}").statusCode()).isEqualTo(200);
        var limited = post("/auth/github/device", "{}");
        assertThat(limited.statusCode()).isEqualTo(429);
        JsonNode error = JSON.readTree(limited.body()).get("error");
        assertThat(error.get("code").asString()).isEqualTo("rate_limited");
        assertThat(error.get("details").get("retryAfterSeconds").asLong()).isPositive();
        assertThat(limited.headers().firstValue("Retry-After")).isPresent();
    }

    @Test void longGithubNamesAreClamped() {
        assertThat(GithubDeviceFlow.clamp("가".repeat(300), GithubDeviceFlow.MAX_DISPLAY_NAME)).hasSize(100);
        assertThat(GithubDeviceFlow.clamp("😀".repeat(150), 100).codePointCount(0, 200)).isEqualTo(100);
        assertThat(GithubDeviceFlow.clamp("short", 100)).isEqualTo("short");
    }
}
