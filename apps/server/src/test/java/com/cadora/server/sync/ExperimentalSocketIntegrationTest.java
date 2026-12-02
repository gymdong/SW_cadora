package com.cadora.server.sync;

import static org.assertj.core.api.Assertions.*;
import com.cadora.server.auth.TokenService;
import java.net.URI;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.UUID;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT,properties={"cadora.sync.experimental-socket=true","cadora.auth.signing-key=test-only-signing-key-at-least-32-bytes"})
@EnabledIfEnvironmentVariable(named="CADORA_MYSQL_TEST",matches="true")
class ExperimentalSocketIntegrationTest {
    @LocalServerPort int port;
    @Autowired JdbcTemplate db;
    String user=UUID.randomUUID().toString();
    static final String KEY="test-only-signing-key-at-least-32-bytes";
    final HttpClient http=HttpClient.newHttpClient(); final JsonMapper json=new JsonMapper();
    @BeforeEach void setup() { db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",user,"test"); }
    @AfterEach void cleanup() { db.update("DELETE FROM users WHERE id=?",user); }
    static class Listener implements WebSocket.Listener {
        final BlockingQueue<String> messages=new LinkedBlockingQueue<>(); final CompletableFuture<Integer> closed=new CompletableFuture<>();
        public CompletionStage<?> onText(WebSocket socket,CharSequence data,boolean last) { messages.add(data.toString()); socket.request(1); return null; }
        public CompletionStage<?> onClose(WebSocket socket,int code,String reason) { closed.complete(code); return null; }
        public void onError(WebSocket socket,Throwable error) { closed.completeExceptionally(error); }
    }
    String token(Clock clock) { return new TokenService(KEY.getBytes(StandardCharsets.UTF_8),clock).issueAccessToken(user); }
    WebSocket connect(String token,Listener listener) { return http.newWebSocketBuilder().header("Authorization","Bearer "+token).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),listener).join(); }
    @Test void actualHandshakeHelloPingAndUnsupportedSubscription() throws Exception {
        var listener=new Listener(); var socket=connect(token(Clock.systemUTC()),listener);
        socket.sendText("{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[]}",true).join();
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("t").asString()).isEqualTo("hello.ok");
        socket.sendText("{\"t\":\"ping\",\"rid\":\"p\"}",true).join();
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("t").asString()).isEqualTo("pong");
        socket.sendClose(1000,"done").join();
        var denied=new Listener(); var another=connect(token(Clock.systemUTC()),denied);
        another.sendText("{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\"ws\",\"afterSeq\":\"0\"}]}",true).join();
        assertThat(json.readTree(denied.messages.poll(5,TimeUnit.SECONDS)).get("code").asString()).isEqualTo("service_unavailable");
        assertThat(denied.closed.get(5,TimeUnit.SECONDS)).isEqualTo(1012);
    }
    @Test void expiredTokenClosesIdleConnectionAndInvalidTokenCannotHandshake() throws Exception {
        assertThatThrownBy(() -> connect("invalid",new Listener())).isInstanceOf(CompletionException.class);
        var listener=new Listener(); var clock=Clock.offset(Clock.systemUTC(),Duration.ofSeconds(-897));
        connect(token(clock),listener);
        assertThat(listener.closed.get(6,TimeUnit.SECONDS)).isEqualTo(4001);
    }
}
