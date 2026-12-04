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
import java.util.HashSet;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT,properties={"cadora.sync.experimental-socket=true","cadora.sync.experimental-alerts=true","cadora.auth.signing-key=test-only-signing-key-at-least-32-bytes"})
@EnabledIfEnvironmentVariable(named="CADORA_MYSQL_TEST",matches="true")
@Import(ExperimentalSocketIntegrationTest.FixtureProvider.class)
class ExperimentalSocketIntegrationTest {
    @TestConfiguration
    static class FixtureProvider {
        @Bean SnapshotStateProvider testSnapshotProvider() {
            return (workspace,recipient) -> new JsonMapper().readTree("{\"config\":null,\"members\":[],\"activeRuns\":[],\"alerts\":[]}");
        }
    }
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
    @Test void unreadSocketDoesNotHoldTeamCommitLock() throws Exception {
        String ws2=UUID.randomUUID().toString();
        db.update("INSERT INTO workspaces(id,name,type,created_at) VALUES(?,?,?,UTC_TIMESTAMP(6))",ws2,"test2","CUSTOM");
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'LEADER',UTC_TIMESTAMP(6))",ws2,user);
        var batch=new java.util.ArrayList<Object[]>(); String branch="x".repeat(100_000);
        for(int i=1;i<=120;i++) {
            String event="{\"id\":\""+UUID.randomUUID()+"\",\"v\":1,\"workspaceId\":\""+ws+"\",\"userId\":\""+user+"\",\"at\":\"2026-11-25T00:00:00Z\",\"type\":\"agent_run\",\"agentRunId\":\"11111111-1111-4111-8111-111111111111\",\"tool\":\"codex\",\"taskTitle\":null,\"branch\":\""+branch+"\",\"status\":\"running\",\"observe\":\"process\"}";
            batch.add(new Object[]{ws,i,i,event});
        }
        db.batchUpdate("INSERT INTO team_events(workspace_id,seq,state_revision,event,received_at) VALUES(?,?,?,?,UTC_TIMESTAMP(6))",batch);
        db.update("UPDATE workspaces SET last_event_seq=120,state_revision=120 WHERE id=?",ws);
        try(var raw=new java.net.Socket()) {
            raw.setReceiveBufferSize(1024); raw.connect(new java.net.InetSocketAddress("127.0.0.1",port)); raw.setSoTimeout(5000);
            var output=raw.getOutputStream(); var input=raw.getInputStream();
            String header="GET /v1/ws HTTP/1.1\r\nHost: localhost:"+port+"\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: MDEyMzQ1Njc4OWFiY2RlZg==\r\nAuthorization: Bearer "+token(Clock.systemUTC())+"\r\n\r\n";
            output.write(header.getBytes(StandardCharsets.US_ASCII)); output.flush();
            int state=0; while(state<4) { int b=input.read(); assertThat(b).isNotEqualTo(-1); state=(state==0&&b==13)?1:(state==1&&b==10)?2:(state==2&&b==13)?3:(state==3&&b==10)?4:0; }
            byte[] hello=("{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"0\"},{\"id\":\""+ws2+"\",\"afterSeq\":\"0\"}]}").getBytes(StandardCharsets.UTF_8);
            var frame=new java.io.DataOutputStream(output); frame.writeByte(0x81); frame.writeByte(0x80|126); frame.writeShort(hello.length); byte[] mask={1,2,3,4}; frame.write(mask); for(int i=0;i<hello.length;i++) frame.writeByte(hello[i]^mask[i%4]); frame.flush();
            Thread.sleep(500);
            var store=new EventStore(db,new TransactionTemplate(manager),Clock.systemUTC(),boundary);
            var event=json.readTree("{\"id\":\""+UUID.randomUUID()+"\",\"v\":1,\"workspaceId\":\""+ws+"\",\"userId\":\""+user+"\",\"at\":\"2026-11-25T00:00:00Z\",\"type\":\"agent_activity\",\"agentRunId\":\"11111111-1111-4111-8111-111111111111\",\"activity\":\"turn_end\"}");
            try(var pool=Executors.newSingleThreadExecutor()) {
                assertThat(pool.submit(() -> store.publish(user,event)).get(3,TimeUnit.SECONDS).seq()).isEqualTo("121");
                var fill=pool.submit(() -> { for(int i=0;i<501;i++) {
                    var copy=(tools.jackson.databind.node.ObjectNode)event.deepCopy(); copy.put("id",UUID.randomUUID().toString()); store.publish(user,copy);
                } return true; });
                assertThat(fill.get(12,TimeUnit.SECONDS)).isTrue();
            }
            raw.setSoTimeout(10000); boolean resync=false;
            for(int i=0;i<150&&!resync;i++) {
                int first=input.read(), second=input.read(); assertThat(first).isNotEqualTo(-1); assertThat(second).isNotEqualTo(-1);
                long length=second&127; if(length==126) length=((long)input.read()<<8)|input.read();
                else if(length==127) { length=0; for(int j=0;j<8;j++) length=(length<<8)|input.read(); }
                assertThat(length).isLessThan(200_000); byte[] payload=input.readNBytes((int)length); assertThat(payload).hasSize((int)length);
                if((first&15)==1 && new String(payload,StandardCharsets.UTF_8).contains("resync_required")) resync=true;
                if((first&15)==8) break;
            }
            assertThat(resync).isTrue();
            var secondEvent=(tools.jackson.databind.node.ObjectNode)event.deepCopy(); secondEvent.put("id",UUID.randomUUID().toString()); secondEvent.put("workspaceId",ws2);
            store.publish(user,secondEvent);
            boolean received=false;
            for(int i=0;i<20&&!received;i++) {
                int first=input.read(), second=input.read(); assertThat(first).isNotEqualTo(-1); assertThat(second).isNotEqualTo(-1);
                long length=second&127; if(length==126) length=((long)input.read()<<8)|input.read();
                else if(length==127) { length=0; for(int j=0;j<8;j++) length=(length<<8)|input.read(); }
                byte[] payload=input.readNBytes((int)length); assertThat(payload).hasSize((int)length);
                if((first&15)==1 && new String(payload,StandardCharsets.UTF_8).contains(ws2)) received=true;
                if((first&15)==8) break;
            }
            assertThat(received).isTrue();
        } finally { db.update("DELETE FROM workspaces WHERE id=?",ws2); }
    }
    @Test void expiredCursorRecoverySubscriptionOverflowsAndRejectsUnappliedSnapshot() throws Exception {
        db.update("UPDATE workspaces SET deleted_event_seq=5,last_event_seq=5 WHERE id=?",ws);
        var listener=new Listener(); var socket=connect(token(Clock.systemUTC()),listener);
        socket.sendText("{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"1\"}]}",true).join();
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("subscriptions").get(0).get("status").asString()).isEqualTo("recovery_required");
        socket.sendText("{\"t\":\"snapshot.subscribe\",\"rid\":\"s1\",\"workspaceId\":\""+ws+"\"}",true).join();
        var subscribed=json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)); assertThat(subscribed.get("t").asString()).isEqualTo("snapshot.subscribed");
        String recoveryToken=subscribed.get("snapshotToken").asString();
        socket.sendText("{\"t\":\"snapshot.apply\",\"rid\":\"s2\",\"workspaceId\":\""+ws+"\",\"snapshotToken\":\""+recoveryToken+"\",\"snapshotSeq\":\"5\",\"stateRevision\":\"0\"}",true).join();
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("code").asString()).isEqualTo("snapshot_invalid");
        var store=new EventStore(db,new TransactionTemplate(manager),Clock.systemUTC(),boundary);
        var event=(tools.jackson.databind.node.ObjectNode)json.readTree("{\"id\":\""+UUID.randomUUID()+"\",\"v\":1,\"workspaceId\":\""+ws+"\",\"userId\":\""+user+"\",\"at\":\"2026-11-25T00:00:00Z\",\"type\":\"agent_activity\",\"agentRunId\":\"11111111-1111-4111-8111-111111111111\",\"activity\":\"turn_end\"}");
        for(int i=0;i<501;i++) { event.put("id",UUID.randomUUID().toString()); store.publish(user,event); }
        var overflow=json.readTree(listener.messages.poll(10,TimeUnit.SECONDS)); assertThat(overflow.get("code").asString()).isEqualTo("resync_required"); assertThat(overflow.get("rid").asString()).isEqualTo("s1");
        socket.sendClose(1000,"done").join();
    }
    @Test void recoverySubscriptionLosesAccessOnRoleChange() throws Exception {
        db.update("UPDATE workspaces SET deleted_event_seq=5,last_event_seq=5 WHERE id=?",ws);
        var listener=new Listener(); var socket=connect(token(Clock.systemUTC()),listener);
        socket.sendText("{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"1\"}]}",true).join();
        listener.messages.poll(5,TimeUnit.SECONDS);
        socket.sendText("{\"t\":\"snapshot.subscribe\",\"rid\":\"s1\",\"workspaceId\":\""+ws+"\"}",true).join();
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("t").asString()).isEqualTo("snapshot.subscribed");
        boundary.commit(ws,() -> { db.queryForObject("SELECT id FROM workspaces WHERE id=? FOR UPDATE",String.class,ws); db.update("UPDATE memberships SET role='VIEWER' WHERE workspace_id=? AND user_id=?",ws,user); db.update("UPDATE workspaces SET state_revision=state_revision+1 WHERE id=?",ws); long revision=db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws); return new TeamCommitBoundary.Result<>(true,new TeamCommitBoundary.Change(revision,null,"{}")); });
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("code").asString()).isEqualTo("forbidden");
        socket.sendClose(1000,"done").join();
    }
    @Test void httpSnapshotAndApplyDeliverOnlyPostReadChangesBeforeReady() throws Exception {
        db.update("UPDATE workspaces SET deleted_event_seq=5,last_event_seq=5 WHERE id=?",ws);
        var listener=new Listener(); String access=token(Clock.systemUTC()); var socket=connect(access,listener);
        socket.sendText("{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"1\"}]}",true).join();
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("subscriptions").get(0).get("status").asString()).isEqualTo("recovery_required");
        socket.sendText("{\"t\":\"snapshot.subscribe\",\"rid\":\"s1\",\"workspaceId\":\""+ws+"\"}",true).join();
        String recovery=json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("snapshotToken").asString();
        var patch=HttpRequest.newBuilder(URI.create("http://localhost:"+port+"/v1/workspaces/"+ws)).header("Authorization","Bearer "+access).header("Content-Type","application/json").method("PATCH",HttpRequest.BodyPublishers.ofString("{\"name\":\"renamed\"}")).build();
        assertThat(http.send(patch,HttpResponse.BodyHandlers.ofString()).statusCode()).isEqualTo(200);
        var store=new EventStore(db,new TransactionTemplate(manager),Clock.systemUTC(),boundary);
        var event=(tools.jackson.databind.node.ObjectNode)json.readTree("{\"id\":\""+UUID.randomUUID()+"\",\"v\":1,\"workspaceId\":\""+ws+"\",\"userId\":\""+user+"\",\"at\":\"2026-11-25T00:00:00Z\",\"type\":\"agent_activity\",\"agentRunId\":\"11111111-1111-4111-8111-111111111111\",\"activity\":\"turn_end\"}");
        store.publish(user,event);
        var request=HttpRequest.newBuilder(URI.create("http://localhost:"+port+"/v1/workspaces/"+ws+"/sync/snapshot")).header("Authorization","Bearer "+access).header("X-Cadora-Snapshot-Token",recovery).GET().build();
        var response=http.send(request,HttpResponse.BodyHandlers.ofString()); assertThat(response.statusCode()).isEqualTo(200);
        var snapshot=json.readTree(response.body()); assertThat(snapshot.get("snapshotSeq").asString()).isEqualTo("6"); assertThat(snapshot.get("stateRevision").asString()).isEqualTo("2");
        assertThat(http.send(request,HttpResponse.BodyHandlers.ofString()).statusCode()).isEqualTo(409);
        event.put("id",UUID.randomUUID().toString()); store.publish(user,event);
        boundary.commit(ws,() -> { db.queryForObject("SELECT id FROM workspaces WHERE id=? FOR UPDATE",String.class,ws); db.update("UPDATE workspaces SET state_revision=state_revision+1 WHERE id=?",ws); long rev=db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws); return new TeamCommitBoundary.Result<>(true,new TeamCommitBoundary.Change(rev,null,"{\"t\":\"state.changed\",\"workspaceId\":\""+ws+"\",\"stateRevision\":\""+rev+"\",\"resources\":[\"config\"]}")); });
        boundary.commit(ws,() -> {
            db.queryForObject("SELECT id FROM workspaces WHERE id=? FOR UPDATE",String.class,ws);
            db.update("UPDATE workspaces SET state_revision=state_revision+1 WHERE id=?",ws);
            long rev=db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws);
            String alert="{\"t\":\"alert\",\"alert\":{\"id\":\"buffered-alert\"}}";
            String caused="{\"t\":\"alert.caused\",\"alertId\":\"buffered-alert\",\"recipientId\":\"recipient\",\"type\":\"db\"}";
            return new TeamCommitBoundary.Result<>(true,new TeamCommitBoundary.Change(rev,null,alert,user),java.util.List.of(new TeamCommitBoundary.Change(rev,null,caused,user)));
        });
        socket.sendText("{\"t\":\"snapshot.apply\",\"rid\":\"bad\",\"workspaceId\":\""+ws+"\",\"snapshotToken\":\""+recovery+"\",\"snapshotSeq\":\"7\",\"stateRevision\":\"1\"}",true).join();
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("code").asString()).isEqualTo("snapshot_invalid");
        socket.sendText("{\"t\":\"snapshot.apply\",\"rid\":\"s2\",\"workspaceId\":\""+ws+"\",\"snapshotToken\":\""+recovery+"\",\"snapshotSeq\":\"6\",\"stateRevision\":\"2\"}",true).join();
        var after=json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)); assertThat(after.get("t").asString()).isEqualTo("event"); assertThat(after.get("seq").asString()).isEqualTo("7");
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("t").asString()).isEqualTo("state.changed");
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("t").asString()).isEqualTo("state.changed");
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("t").asString()).isEqualTo("alert.caused");
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("t").asString()).isEqualTo("snapshot.ready");
        event.put("id",UUID.randomUUID().toString()); store.publish(user,event);
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("seq").asString()).isEqualTo("8");
        boundary.commit(ws,() -> {
            db.queryForObject("SELECT id FROM workspaces WHERE id=? FOR UPDATE",String.class,ws);
            db.update("UPDATE workspaces SET state_revision=state_revision+1 WHERE id=?",ws);
            long rev=db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws);
            String alert="{\"t\":\"alert\",\"alert\":{\"id\":\"test-alert\"}}";
            String caused="{\"t\":\"alert.caused\",\"alertId\":\"test-alert\",\"recipientId\":\"recipient\",\"type\":\"db\"}";
            return new TeamCommitBoundary.Result<>(true,new TeamCommitBoundary.Change(rev,null,alert,user),java.util.List.of(new TeamCommitBoundary.Change(rev,null,caused,user)));
        });
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("t").asString()).isEqualTo("alert");
        assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("t").asString()).isEqualTo("alert.caused");
        socket.sendClose(1000,"done").join();
    }
    @Test void unknownRunEventStaysPrivateAndOnlyItsAuthorReceivesMismatchNotice() throws Exception {
        String other=UUID.randomUUID().toString(), run=UUID.randomUUID().toString();
        db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",other,"other");
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'MEMBER',UTC_TIMESTAMP(6))",ws,other);
        var ownerListener=new Listener(); var otherListener=new Listener();
        var ownerSocket=connect(token(Clock.systemUTC()),ownerListener);
        String otherToken=new TokenService(KEY.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(other);
        var otherSocket=connect(otherToken,otherListener);
        String hello="{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"0\"}]}";
        try {
            ownerSocket.sendText(hello,true).join(); otherSocket.sendText(hello,true).join(); ownerListener.messages.poll(5,TimeUnit.SECONDS); otherListener.messages.poll(5,TimeUnit.SECONDS);
            String pending="{\"id\":\""+UUID.randomUUID()+"\",\"v\":1,\"workspaceId\":\""+ws+"\",\"userId\":\""+other+"\",\"at\":\"2026-11-25T00:00:00Z\",\"type\":\"agent_status\",\"agentRunId\":\""+run+"\",\"status\":\"working\",\"source\":\"hook\"}";
            otherSocket.sendText("{\"t\":\"event.publish\",\"rid\":\"p\",\"event\":"+pending+"}",true).join();
            assertThat(otherListener.messages.poll(5,TimeUnit.SECONDS)).isNotNull(); assertThat(otherListener.messages.poll(5,TimeUnit.SECONDS)).isNotNull();
            assertThat(ownerListener.messages.poll(300,TimeUnit.MILLISECONDS)).isNull();
            String start="{\"id\":\""+UUID.randomUUID()+"\",\"v\":1,\"workspaceId\":\""+ws+"\",\"userId\":\""+user+"\",\"at\":\"2026-11-25T00:00:00Z\",\"type\":\"agent_run\",\"agentRunId\":\""+run+"\",\"tool\":\"codex\",\"taskTitle\":null,\"branch\":\"main\",\"status\":\"running\",\"observe\":\"process\"}";
            ownerSocket.sendText("{\"t\":\"event.publish\",\"rid\":\"r\",\"event\":"+start+"}",true).join();
            boolean conflict=false; for(int i=0;i<2;i++) { var m=json.readTree(otherListener.messages.poll(5,TimeUnit.SECONDS)); if(m.has("code") && m.get("code").asString().equals("run_ownership_conflict")) conflict=true; }
            assertThat(conflict).isTrue();
            for(int i=0;i<2;i++) assertThat(json.readTree(ownerListener.messages.poll(5,TimeUnit.SECONDS)).get("t").asString()).isIn("ack","event");
            assertThat(ownerListener.messages.poll(300,TimeUnit.MILLISECONDS)).isNull();
        } finally {
            ownerSocket.sendClose(1000,"done").join(); otherSocket.sendClose(1000,"done").join();
            db.update("DELETE FROM memberships WHERE workspace_id=? AND user_id=?",ws,other); db.update("DELETE FROM users WHERE id=?",other);
        }
    }
    @Test void alertNotificationIsDeliveredOnlyToRecipient() throws Exception {
        String recipient=UUID.randomUUID().toString(); db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",recipient,"recipient");
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'MEMBER',UTC_TIMESTAMP(6))",ws,recipient);
        db.update("UPDATE workspaces SET config_version=1 WHERE id=?",ws);
        db.update("INSERT INTO config_versions(workspace_id,version,config,author_id,summary,created_at) VALUES(?,1,?,?,?,UTC_TIMESTAMP(6))",ws,"{\"repo\":{\"baseBranch\":\"main\"}}",user,"");
        var eventStore=new EventStore(db,new TransactionTemplate(manager),Clock.systemUTC(),boundary);
        var run=json.readTree("{\"id\":\""+UUID.randomUUID()+"\",\"v\":1,\"workspaceId\":\""+ws+"\",\"userId\":\""+recipient+"\",\"at\":\"2026-11-25T00:00:00Z\",\"type\":\"agent_run\",\"agentRunId\":\""+UUID.randomUUID()+"\",\"tool\":\"codex\",\"taskTitle\":null,\"branch\":\"main\",\"status\":\"running\",\"observe\":\"process\"}"); eventStore.publish(recipient,run);
        var actorListener=new Listener(); var recipientListener=new Listener(); var actorSocket=connect(token(Clock.systemUTC()),actorListener);
        String recipientToken=new TokenService(KEY.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(recipient); var recipientSocket=connect(recipientToken,recipientListener);
        String hello="{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"1\"}]}";
        try {
            actorSocket.sendText(hello,true).join(); recipientSocket.sendText(hello,true).join(); actorListener.messages.poll(5,TimeUnit.SECONDS); recipientListener.messages.poll(5,TimeUnit.SECONDS);
            String file="{\"id\":\""+UUID.randomUUID()+"\",\"v\":1,\"workspaceId\":\""+ws+"\",\"userId\":\""+user+"\",\"at\":\"2026-11-25T00:00:00Z\",\"type\":\"file_change\",\"agentRunId\":null,\"tool\":null,\"taskTitle\":null,\"branch\":\"feature\",\"relativePath\":\"prisma/schema.prisma\",\"changeType\":\"modified\",\"category\":\"db-schema\",\"source\":\"watcher\"}";
            actorSocket.sendText("{\"t\":\"event.publish\",\"rid\":\"p\",\"event\":"+file+"}",true).join();
            var seen=new HashSet<String>(); for(int i=0;i<2;i++) seen.add(json.readTree(recipientListener.messages.poll(5,TimeUnit.SECONDS)).get("t").asString()); assertThat(seen).containsExactlyInAnyOrder("event","state.changed");
            for(int i=0;i<2;i++) assertThat(json.readTree(actorListener.messages.poll(5,TimeUnit.SECONDS)).get("t").asString()).isIn("event","ack");
            assertThat(actorListener.messages.poll(300,TimeUnit.MILLISECONDS)).isNull();
            var listRequest=HttpRequest.newBuilder(URI.create("http://localhost:"+port+"/v1/workspaces/"+ws+"/alerts")).header("Authorization","Bearer "+recipientToken).GET().build();
            var response=http.send(listRequest,HttpResponse.BodyHandlers.ofString()); assertThat(response.statusCode()).isEqualTo(200); var alert=json.readTree(response.body()).get(0); assertThat(alert.get("type").asString()).isEqualTo("db");
            var denied=HttpRequest.newBuilder(URI.create("http://localhost:"+port+"/v1/alerts/"+alert.get("id").asString()+"/evidence")).header("Authorization","Bearer "+token(Clock.systemUTC())).GET().build();
            assertThat(http.send(denied,HttpResponse.BodyHandlers.ofString()).statusCode()).isEqualTo(404);
        } finally {
            actorSocket.sendClose(1000,"done").join(); recipientSocket.sendClose(1000,"done").join(); db.update("DELETE FROM workspaces WHERE id=?",ws); db.update("DELETE FROM users WHERE id=?",recipient);
        }
    }
    @Test void expiredTokenClosesIdleConnectionAndInvalidTokenCannotHandshake() throws Exception {
        assertThatThrownBy(() -> connect("invalid",new Listener())).isInstanceOf(CompletionException.class);
        var listener=new Listener(); var clock=Clock.offset(Clock.systemUTC(),Duration.ofSeconds(-897));
        connect(token(clock),listener);
        assertThat(listener.closed.get(6,TimeUnit.SECONDS)).isEqualTo(4001);
    }
}
