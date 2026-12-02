package com.cadora.server.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import org.junit.jupiter.api.AfterEach;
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

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT,properties={
    "cadora.auth.signing-key=test-only-signing-key-at-least-32-bytes",
    "cadora.auth.github-client-id=mock-client",
    "cadora.auth.dev-login-enabled=true", "NODE_ENV=production"})
@Import(GithubDeviceHttpIntegrationTest.ProviderConfig.class)
@EnabledIfEnvironmentVariable(named="CADORA_MYSQL_TEST",matches="true")
class GithubDeviceHttpIntegrationTest {
    private static final String GITHUB_ID="812736541";
    private static final JsonMapper JSON=new JsonMapper();
    @LocalServerPort int port;
    @Autowired JdbcTemplate db;
    @TestConfiguration static class ProviderConfig {
        @Bean GithubDeviceFlow.Provider githubProvider() {
            return new GithubDeviceFlow.Provider() {
                public JsonNode device(String id) {return JSON.readTree("{\"device_code\":\"mock-device\",\"user_code\":\"ABCD\",\"verification_uri\":\"https://github.com/login/device\",\"interval\":1,\"expires_in\":60}");}
                public JsonNode poll(String id,String code) {return JSON.readTree("{\"access_token\":\"mock-provider-token\"}");}
                public JsonNode user(String token) {return JSON.readTree("{\"id\":"+GITHUB_ID+",\"login\":\"mock-user\",\"name\":\"Mock User\",\"avatar_url\":null}");}
            };
        }
    }
    @AfterEach void cleanup() {
        db.update("DELETE FROM refresh_sessions WHERE user_id IN (SELECT id FROM users WHERE github_id=?)",GITHUB_ID);
        db.update("DELETE FROM users WHERE github_id=?",GITHUB_ID);
    }
    private HttpResponse<String> post(String path,String body) throws Exception {
        var request=HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+"/v1"+path)).header("Content-Type","application/json").POST(HttpRequest.BodyPublishers.ofString(body)).build();
        return HttpClient.newHttpClient().send(request,HttpResponse.BodyHandlers.ofString());
    }
    private HttpResponse<String> get(String path,String authorization) throws Exception {
        var request=HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+"/v1"+path)).header("Authorization",authorization).GET().build();
        return HttpClient.newHttpClient().send(request,HttpResponse.BodyHandlers.ofString());
    }
    @Test void githubSuccessCreatesUserAndIndependentDeviceSessionsOverHttp() throws Exception {
        var first=login();var second=login();
        assertThat(first.get("user").get("id").asString()).matches("c[a-z0-9]{24}").isEqualTo(second.get("user").get("id").asString());
        assertThat(first.get("refreshToken").asString()).isNotEqualTo(second.get("refreshToken").asString());
        var me=get("/me","Bearer "+first.get("accessToken").asString());
        assertThat(me.statusCode()).isEqualTo(200);
        assertThat(JSON.readTree(me.body()).get("id").asString()).isEqualTo(first.get("user").get("id").asString());
        assertThat(get("/workspaces","Bearer invalid").statusCode()).isEqualTo(401);
        assertThat(db.queryForObject("SELECT COUNT(*) FROM users WHERE github_id=?",Integer.class,GITHUB_ID)).isEqualTo(1);
        assertThat(db.queryForObject("SELECT COUNT(*) FROM refresh_sessions WHERE user_id=?",Integer.class,first.get("user").get("id").asString())).isEqualTo(2);
        assertThat(db.queryForObject("SELECT COUNT(*) FROM refresh_sessions WHERE token_hash=?",Integer.class,TokenService.hashRefreshToken(first.get("refreshToken").asString()))).isEqualTo(1);
    }
    @Test void productionHidesDevLoginBeforeParsingBody() throws Exception {
        var malformed=post("/auth/dev-login","{");
        assertThat(malformed.statusCode()).isEqualTo(404);
        assertThat(JSON.readTree(malformed.body()).get("error").get("code").asString()).isEqualTo("not_found");
        assertThat(post("/auth/dev-login","x".repeat(1024*1024+1)).statusCode()).isEqualTo(404);
    }
    @Test void authRejectsUnknownAndNonStringFields() throws Exception {
        assertThat(post("/auth/github/device","{\"extra\":true}").statusCode()).isEqualTo(400);
        assertThat(post("/auth/github/poll","{\"deviceCode\":12}").statusCode()).isEqualTo(400);
        assertThat(post("/auth/refresh","{\"refreshToken\":\"x\",\"extra\":true}").statusCode()).isEqualTo(400);
        assertThat(post("/auth/refresh","{\"refreshToken\":123}").statusCode()).isEqualTo(400);
    }
    private JsonNode login() throws Exception {
        var start=post("/auth/github/device","{}"); assertThat(start.statusCode()).isEqualTo(200);
        assertThat(JSON.readTree(start.body()).get("deviceCode").asString()).isEqualTo("mock-device");
        Thread.sleep(1100);
        var complete=post("/auth/github/poll","{\"deviceCode\":\"mock-device\"}");assertThat(complete.statusCode()).isEqualTo(200);
        return JSON.readTree(complete.body());
    }
}
