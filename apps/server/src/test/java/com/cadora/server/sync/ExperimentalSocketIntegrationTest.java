package com.cadora.server.sync;

import static org.assertj.core.api.Assertions.*;
import com.cadora.server.auth.TokenService;
import com.cadora.server.events.EventStore;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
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
    @Autowired PlatformTransactionManager manager;
    @Autowired TeamCommitBoundary boundary;
    final String ws=UUID.randomUUID().toString();
    String user=UUID.randomUUID().toString();
    static final String KEY="test-only-signing-key-at-least-32-bytes";
    final HttpClient http=HttpClient.newHttpClient(); final JsonMapper json=new JsonMapper();
    @BeforeEach void setup() { db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",user,"test"); db.update("INSERT INTO workspaces(id,name,type,created_at) VALUES(?,?,?,UTC_TIMESTAMP(6))",ws,"test","CUSTOM"); db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'LEADER',UTC_TIMESTAMP(6))",ws,user); }
    @AfterEach void cleanup() { db.update("DELETE FROM workspaces WHERE id=?",ws); db.update("DELETE FROM users WHERE id=?",user); }
    static class Listener implements WebSocket.Listener {
        final BlockingQueue<String> messages=new LinkedBlockingQueue<>(); final CompletableFuture<Integer> closed=new CompletableFuture<>();
        final StringBuilder parts=new StringBuilder();
        public CompletionStage<?> onText(WebSocket socket,CharSequence data,boolean last) { parts.append(data); if(last) { messages.add(parts.toString()); parts.setLength(0); } socket.request(1); return null; }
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
        assertThat(json.readTree(denied.messages.poll(5,TimeUnit.SECONDS)).get("subscriptions").get(0).get("status").asString()).isEqualTo("not_found");
        another.sendClose(1000,"done").join();
    }
    @Test void realReplayPublishDedupAndPermissionDenial() throws Exception {
        String id=UUID.randomUUID().toString();
        String event="{\"id\":\""+id+"\",\"v\":1,\"workspaceId\":\""+ws+"\",\"userId\":\""+user+"\",\"at\":\"2026-11-25T00:00:00Z\",\"type\":\"agent_activity\",\"agentRunId\":\"11111111-1111-4111-8111-111111111111\",\"activity\":\"turn_end\"}";
        new EventStore(db,new TransactionTemplate(manager),Clock.systemUTC(),boundary).publish(user,json.readTree(event));
        var listener=new Listener(); var socket=connect(token(Clock.systemUTC()),listener);
        socket.sendText("{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"0\"}]}",true).join();
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("subscriptions").get(0).get("status").asString()).isEqualTo("subscribed");
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("seq").asString()).isEqualTo("1");
        socket.sendText("{\"t\":\"event.publish\",\"rid\":\"p\",\"event\":"+event+"}",true).join();
        var ack=json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)); assertThat(ack.get("t").asString()).isEqualTo("ack"); assertThat(ack.get("seq").asString()).isEqualTo("1");
        String next=event.replace(id,UUID.randomUUID().toString()); socket.sendText("{\"t\":\"event.publish\",\"rid\":\"p2\",\"event\":"+next+"}",true).join();
        var first=json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)); var second=json.readTree(listener.messages.poll(5,TimeUnit.SECONDS));
        assertThat(java.util.Set.of(first.get("t").asString(),second.get("t").asString())).containsExactlyInAnyOrder("event","ack");
        db.update("UPDATE memberships SET role='VIEWER' WHERE workspace_id=? AND user_id=?",ws,user);
        socket.sendText("{\"t\":\"event.publish\",\"rid\":\"p3\",\"event\":"+next+"}",true).join();
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("code").asString()).isEqualTo("forbidden");
        socket.sendClose(1000,"done").join();
    }
    @Test void concurrentReplayAndLiveEventsHaveNoSequenceGap() throws Exception {
        var eventStore=new EventStore(db,new TransactionTemplate(manager),Clock.systemUTC(),boundary);
        var listener=new Listener(); var socket=connect(token(Clock.systemUTC()),listener);
        try(var pool=Executors.newSingleThreadExecutor()) {
            var gate=new CountDownLatch(1);
            var writes=pool.submit(() -> { gate.await(); for(int i=0;i<30;i++) {
                String event="{\"id\":\""+UUID.randomUUID()+"\",\"v\":1,\"workspaceId\":\""+ws+"\",\"userId\":\""+user+"\",\"at\":\"2026-11-25T00:00:00Z\",\"type\":\"agent_activity\",\"agentRunId\":\"11111111-1111-4111-8111-111111111111\",\"activity\":\"turn_end\"}";
                eventStore.publish(user,json.readTree(event));
            } return null; });
            gate.countDown();
            socket.sendText("{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"0\"}]}",true).join();
            assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("t").asString()).isEqualTo("hello.ok");
            writes.get(15,TimeUnit.SECONDS);
            for(int i=1;i<=30;i++) { String message=listener.messages.poll(10,TimeUnit.SECONDS); assertThat(message).isNotNull(); assertThat(json.readTree(message).get("seq").asString()).isEqualTo(Integer.toString(i)); }
        } finally { socket.sendClose(1000,"done").join(); }
    }
    @Test void replaysMoreThanOutputQueueCapacityInOrder() throws Exception {
        var batch=new java.util.ArrayList<Object[]>();
        for(int i=1;i<=1200;i++) {
            String event="{\"id\":\""+UUID.randomUUID()+"\",\"v\":1,\"workspaceId\":\""+ws+"\",\"userId\":\""+user+"\",\"at\":\"2026-11-25T00:00:00Z\",\"type\":\"agent_activity\",\"agentRunId\":\"11111111-1111-4111-8111-111111111111\",\"activity\":\"turn_end\"}";
            batch.add(new Object[]{ws,i,i,event});
        }
        db.batchUpdate("INSERT INTO team_events(workspace_id,seq,state_revision,event,received_at) VALUES(?,?,?,?,UTC_TIMESTAMP(6))",batch);
        db.update("UPDATE workspaces SET last_event_seq=1200,state_revision=1200 WHERE id=?",ws);
        var listener=new Listener(); var socket=connect(token(Clock.systemUTC()),listener);
        socket.sendText("{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"0\"}]}",true).join();
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("t").asString()).isEqualTo("hello.ok");
        for(int i=1;i<=1200;i++) { String message=listener.messages.poll(10,TimeUnit.SECONDS); assertThat(message).isNotNull(); assertThat(json.readTree(message).get("seq").asString()).isEqualTo(Integer.toString(i)); }
        socket.sendClose(1000,"done").join();
    }
    @Test void viewerReceivesOnlyMinimalConfigNotification() throws Exception {
        db.update("UPDATE memberships SET role='VIEWER' WHERE workspace_id=? AND user_id=?",ws,user);
        var listener=new Listener(); var socket=connect(token(Clock.systemUTC()),listener);
        socket.sendText("{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"0\"}]}",true).join();
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("subscriptions").get(0).get("status").asString()).isEqualTo("subscribed");
        boundary.commit(ws,() -> {
            db.queryForObject("SELECT id FROM workspaces WHERE id=? FOR UPDATE",String.class,ws);
            db.update("UPDATE workspaces SET config_version=1,state_revision=1 WHERE id=?",ws);
            return new TeamCommitBoundary.Result<>(true,new TeamCommitBoundary.Change(1,null,"{\"t\":\"state.changed\",\"workspaceId\":\""+ws+"\",\"stateRevision\":\"1\",\"resources\":[\"config\"]}"));
        });
        var update=json.readTree(listener.messages.poll(5,TimeUnit.SECONDS));
        assertThat(update.get("t").asString()).isEqualTo("config.updated"); assertThat(update.propertyNames()).containsExactlyInAnyOrder("t","workspaceId","version");
        String event="{\"id\":\""+UUID.randomUUID()+"\",\"v\":1,\"workspaceId\":\""+ws+"\",\"userId\":\""+user+"\",\"at\":\"2026-11-25T00:00:00Z\",\"type\":\"agent_activity\",\"agentRunId\":\"11111111-1111-4111-8111-111111111111\",\"activity\":\"turn_end\"}";
        socket.sendText("{\"t\":\"event.publish\",\"rid\":\"p\",\"event\":"+event+"}",true).join();
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("code").asString()).isEqualTo("forbidden");
        socket.sendClose(1000,"done").join();
    }
    @Test void expiredTokenClosesIdleConnectionAndInvalidTokenCannotHandshake() throws Exception {
        assertThatThrownBy(() -> connect("invalid",new Listener())).isInstanceOf(CompletionException.class);
        var listener=new Listener(); var clock=Clock.offset(Clock.systemUTC(),Duration.ofSeconds(-897));
        connect(token(clock),listener);
        assertThat(listener.closed.get(6,TimeUnit.SECONDS)).isEqualTo(4001);
    }
}
