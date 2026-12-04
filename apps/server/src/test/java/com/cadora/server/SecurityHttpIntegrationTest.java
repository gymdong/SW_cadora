package com.cadora.server;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayInputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** 실제 HTTP로만 드러나는 보호(본문 상한 필터, 세션 폐기 필터, 오류 형식)를 확인한다. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
    "cadora.auth.signing-key=test-only-signing-key-at-least-32-bytes",
    "cadora.auth.dev-login-enabled=true"})
@EnabledIfEnvironmentVariable(named = "CADORA_MYSQL_TEST", matches = "true")
class SecurityHttpIntegrationTest {
    private static final JsonMapper JSON = new JsonMapper();
    @LocalServerPort int port;
    @Autowired JdbcTemplate db;
    private final HttpClient http = HttpClient.newHttpClient();
    private final List<String> users = new ArrayList<>();

    @AfterEach void cleanup() {
        for (String id : users) { db.update("DELETE FROM refresh_sessions WHERE user_id=?", id); db.update("DELETE FROM users WHERE id=?", id); }
    }

    private HttpResponse<String> send(String method, String path, String contentType, HttpRequest.BodyPublisher body, String auth) throws Exception {
        var builder = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path)).method(method, body == null ? HttpRequest.BodyPublishers.noBody() : body);
        if (contentType != null) builder.header("Content-Type", contentType);
        if (auth != null) builder.header("Authorization", auth);
        return http.send(builder.build(), HttpResponse.BodyHandlers.ofString());
    }
    private static String code(HttpResponse<String> response) { return JSON.readTree(response.body()).get("error").get("code").asString(); }
    private JsonNode devLogin() throws Exception {
        var response = send("POST", "/v1/auth/dev-login", "application/json", HttpRequest.BodyPublishers.ofString("{\"displayName\":\"보안 점검\"}"), null);
        assertThat(response.statusCode()).isEqualTo(200);
        JsonNode login = JSON.readTree(response.body());
        users.add(login.get("user").get("id").asString());
        return login;
    }

    @Test void everyBodyOverOneMebibyteIsRejectedWhateverItsTypeOrPath() throws Exception {
        byte[] big = ("{\"refreshToken\":\"x\",\"pad\":\"" + "a".repeat(2 * 1024 * 1024) + "\"}").getBytes(StandardCharsets.UTF_8);
        for (String type : List.of("application/json", "application/x+json", "application/vnd.cadora+json", "text/plain")) {
            var response = send("POST", "/v1/auth/refresh", type, HttpRequest.BodyPublishers.ofByteArray(big), null);
            assertThat(response.statusCode()).as(type).isEqualTo(413);
            assertThat(code(response)).isEqualTo("payload_too_large");
        }
        assertThat(send("POST", "/v1;x/auth/refresh", "application/json", HttpRequest.BodyPublishers.ofByteArray(big), null).statusCode()).isEqualTo(413);
        // 길이를 알리지 않는 chunked 본문도 1 MiB에서 끊는다
        var chunked = send("POST", "/v1/auth/refresh", "application/x+json", HttpRequest.BodyPublishers.ofInputStream(() -> new ByteArrayInputStream(big)), null);
        assertThat(chunked.statusCode()).isEqualTo(413);
        // 상한 안의 본문은 평소처럼 처리한다
        assertThat(send("POST", "/v1/auth/refresh", "application/json", HttpRequest.BodyPublishers.ofString("{\"refreshToken\":\"x\"}"), null).statusCode()).isEqualTo(401);
    }

    @Test void errorsAlwaysUseTheApiEnvelope() throws Exception {
        String auth = "Bearer " + devLogin().get("accessToken").asString();
        var method = send("DELETE", "/v1/me", null, null, auth);
        assertThat(method.statusCode()).isEqualTo(405);
        assertThat(code(method)).isEqualTo("method_not_allowed");
        var media = send("POST", "/v1/workspaces", "text/plain", HttpRequest.BodyPublishers.ofString("name=x"), auth);
        assertThat(media.statusCode()).isEqualTo(415);
        assertThat(code(media)).isEqualTo("unsupported_media_type");
        var missing = send("GET", "/v1/no-such-route", null, null, null);
        assertThat(missing.statusCode()).isEqualTo(404);
        assertThat(code(missing)).isEqualTo("not_found");
        assertThat(missing.body()).doesNotContain("timestamp").doesNotContain("path");
    }

    @Test void logoutEndsTheAccessTokenRightAway() throws Exception {
        JsonNode login = devLogin();
        String auth = "Bearer " + login.get("accessToken").asString();
        assertThat(send("GET", "/v1/me", null, null, auth).statusCode()).isEqualTo(200);
        var logout = send("POST", "/v1/auth/logout", "application/json", HttpRequest.BodyPublishers.ofString("{\"refreshToken\":\"" + login.get("refreshToken").asString() + "\"}"), auth);
        assertThat(logout.statusCode()).isEqualTo(204);
        var me = send("GET", "/v1/me", null, null, auth);
        assertThat(me.statusCode()).isEqualTo(401);
        assertThat(code(me)).isEqualTo("unauthenticated");
        assertThat(send("GET", "/v1/workspaces", null, null, auth).statusCode()).isEqualTo(401);
    }
}
