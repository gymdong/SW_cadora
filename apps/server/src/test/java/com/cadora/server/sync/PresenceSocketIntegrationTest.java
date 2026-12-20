package com.cadora.server.sync;

import static org.assertj.core.api.Assertions.*;
import com.cadora.server.auth.TokenService;
import java.net.URI;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.UUID;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT,properties={"cadora.sync.experimental-socket=true","cadora.sync.experimental-presence=true","cadora.sync.experimental-snapshot-provider=true","cadora.auth.signing-key=test-only-signing-key-at-least-32-bytes"})
@EnabledIfEnvironmentVariable(named="CADORA_MYSQL_TEST",matches="true")
class PresenceSocketIntegrationTest {
    @LocalServerPort int port;
    @Autowired JdbcTemplate db;
    @Autowired TeamCommitBoundary boundary;
    @Autowired PresenceRegistry presence;
    @Autowired ExperimentalSocket endpoint;
    final String user=UUID.randomUUID().toString(),ws=UUID.randomUUID().toString();
    final HttpClient http=HttpClient.newHttpClient(); final JsonMapper json=new JsonMapper();
    final String key="test-only-signing-key-at-least-32-bytes";
    static class Listener implements WebSocket.Listener {
        final BlockingQueue<String> messages=new LinkedBlockingQueue<>(); final StringBuilder text=new StringBuilder();
        public CompletionStage<?> onText(WebSocket ws,CharSequence part,boolean last) { text.append(part); if(last) { messages.add(text.toString()); text.setLength(0); } ws.request(1); return null; }
    }
    @BeforeEach void setup() {
        db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",user,"test");
        db.update("INSERT INTO workspaces(id,name,type,created_at,deleted_event_seq,last_event_seq) VALUES(?,?,?,UTC_TIMESTAMP(6),5,5)",ws,"test","CUSTOM");
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,?,UTC_TIMESTAMP(6))",ws,user,"LEADER");
    }
    @AfterEach void cleanup() { db.update("DELETE FROM workspaces WHERE id=?",ws); db.update("DELETE FROM users WHERE id=?",user); }
    String message(Listener l) throws Exception { String value=l.messages.poll(10,TimeUnit.SECONDS); assertThat(value).isNotNull(); return value; }
    @Test void presenceIsConsistentAcrossSnapshotBufferAndDisconnect() throws Exception {
        String access=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(user);
        var a=new Listener(); var b=new Listener();
        var first=http.newWebSocketBuilder().header("Authorization","Bearer "+access).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),a).join();
        var second=http.newWebSocketBuilder().header("Authorization","Bearer "+access).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),b).join();
        String prefix="{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"";
        try {
            first.sendText(prefix+"0\"}]}",true).join(); assertThat(json.readTree(message(a)).get("subscriptions").get(0).get("status").asString()).isEqualTo("subscribed");
            second.sendText(prefix+"1\"}]}",true).join(); assertThat(json.readTree(message(b)).get("subscriptions").get(0).get("status").asString()).isEqualTo("recovery_required");
            second.sendText("{\"t\":\"snapshot.subscribe\",\"rid\":\"s\",\"workspaceId\":\""+ws+"\"}",true).join();
            String recovery=json.readTree(message(b)).get("snapshotToken").asString();
            first.sendText("{\"t\":\"presence.update\",\"rid\":\"p\",\"workspaceId\":\""+ws+"\",\"state\":\"active\"}",true).join();
            assertThat(json.readTree(message(a)).get("state").asString()).isEqualTo("active");
            var request=HttpRequest.newBuilder(URI.create("http://localhost:"+port+"/v1/workspaces/"+ws+"/sync/snapshot")).header("Authorization","Bearer "+access).header("X-Cadora-Snapshot-Token",recovery).GET().build();
            var response=http.send(request,HttpResponse.BodyHandlers.ofString()); assertThat(response.statusCode()).isEqualTo(200);
            var snapshot=json.readTree(response.body()); assertThat(snapshot.get("members").get(0).get("online").asBoolean()).isTrue();
            assertThat(snapshot.get("stateRevision").asString()).isEqualTo("1");
            first.sendText("{\"t\":\"presence.update\",\"rid\":\"p2\",\"workspaceId\":\""+ws+"\",\"state\":\"background\"}",true).join();
            assertThat(json.readTree(message(a)).get("state").asString()).isEqualTo("background");
            second.sendText("{\"t\":\"snapshot.apply\",\"rid\":\"s2\",\"workspaceId\":\""+ws+"\",\"snapshotToken\":\""+recovery+"\",\"snapshotSeq\":\"5\",\"stateRevision\":\"1\"}",true).join();
            assertThat(json.readTree(message(b)).get("state").asString()).isEqualTo("background");
            assertThat(json.readTree(message(b)).get("t").asString()).isEqualTo("snapshot.ready");
            var members=HttpRequest.newBuilder(URI.create("http://localhost:"+port+"/v1/workspaces/"+ws+"/members")).header("Authorization","Bearer "+access).GET().build();
            assertThat(json.readTree(http.send(members,HttpResponse.BodyHandlers.ofString()).body()).get(0).get("online").asBoolean()).isTrue();
            first.sendClose(1000,"done").join();
            assertThat(json.readTree(message(b)).get("state").asString()).isEqualTo("offline");
            assertThat(json.readTree(http.send(members,HttpResponse.BodyHandlers.ofString()).body()).get(0).get("online").asBoolean()).isFalse();
        } finally { first.abort(); second.sendClose(1000,"done").join(); }
    }

    @Test void concurrentSnapshotAndPresenceHaveNoLostTransition() throws Exception {
        String access=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(user);
        var a=new Listener(); var b=new Listener();
        var first=http.newWebSocketBuilder().header("Authorization","Bearer "+access).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),a).join();
        var second=http.newWebSocketBuilder().header("Authorization","Bearer "+access).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),b).join();
        String prefix="{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"";
        try(var pool=Executors.newSingleThreadExecutor()) {
            first.sendText(prefix+"0\"}]}",true).join(); message(a);
            second.sendText(prefix+"1\"}]}",true).join(); message(b);
            second.sendText("{\"t\":\"snapshot.subscribe\",\"rid\":\"s\",\"workspaceId\":\""+ws+"\"}",true).join();
            String token=json.readTree(message(b)).get("snapshotToken").asString();
            var request=HttpRequest.newBuilder(URI.create("http://localhost:"+port+"/v1/workspaces/"+ws+"/sync/snapshot")).header("Authorization","Bearer "+access).header("X-Cadora-Snapshot-Token",token).GET().build();
            var gate=new CountDownLatch(1); var response=pool.submit(()->{ gate.await(); return http.send(request,HttpResponse.BodyHandlers.ofString()); });
            gate.countDown(); first.sendText("{\"t\":\"presence.update\",\"rid\":\"p\",\"workspaceId\":\""+ws+"\",\"state\":\"active\"}",true).join();
            assertThat(json.readTree(message(a)).get("state").asString()).isEqualTo("active");
            var result=response.get(10,TimeUnit.SECONDS); assertThat(result.statusCode()).isEqualTo(200); var snapshot=json.readTree(result.body());
            String revision=snapshot.get("stateRevision").asString(); boolean online=snapshot.get("members").get(0).get("online").asBoolean();
            assertThat(revision).isIn("0","1"); assertThat(online).isEqualTo(revision.equals("1"));
            second.sendText("{\"t\":\"snapshot.apply\",\"rid\":\"s2\",\"workspaceId\":\""+ws+"\",\"snapshotToken\":\""+token+"\",\"snapshotSeq\":\"5\",\"stateRevision\":\""+revision+"\"}",true).join();
            if(revision.equals("0")) assertThat(json.readTree(message(b)).get("state").asString()).isEqualTo("active");
            assertThat(json.readTree(message(b)).get("t").asString()).isEqualTo("snapshot.ready");
        } finally { first.sendClose(1000,"done").join(); second.sendClose(1000,"done").join(); }
    }


    @Test void multipleConnectionsAggregateAndViewerCannotPublish() throws Exception {
        String viewer=UUID.randomUUID().toString();
        db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",viewer,"viewer");
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,?,UTC_TIMESTAMP(6))",ws,viewer,"VIEWER");
        String access=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(user);
        String viewerAccess=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(viewer);
        var a=new Listener(); var b=new Listener(); var v=new Listener();
        var first=http.newWebSocketBuilder().header("Authorization","Bearer "+access).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),a).join();
        var second=http.newWebSocketBuilder().header("Authorization","Bearer "+access).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),b).join();
        var third=http.newWebSocketBuilder().header("Authorization","Bearer "+viewerAccess).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),v).join();
        String hello="{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"0\"}]}";
        try {
            first.sendText(hello,true).join(); message(a); second.sendText(hello,true).join(); message(b); third.sendText(hello,true).join(); message(v);
            first.sendText("{\"t\":\"presence.update\",\"rid\":\"p\",\"workspaceId\":\""+ws+"\",\"state\":\"active\"}",true).join();
            assertThat(json.readTree(message(a)).get("state").asString()).isEqualTo("active"); assertThat(json.readTree(message(b)).get("state").asString()).isEqualTo("active");
            assertThat(v.messages.poll(300,TimeUnit.MILLISECONDS)).isNull();
            third.sendText("{\"t\":\"presence.update\",\"rid\":\"v\",\"workspaceId\":\""+ws+"\",\"state\":\"active\"}",true).join();
            assertThat(json.readTree(message(v)).get("code").asString()).isEqualTo("forbidden");
            second.sendText("{\"t\":\"presence.update\",\"rid\":\"p2\",\"workspaceId\":\""+ws+"\",\"state\":\"background\"}",true).join();
            assertThat(b.messages.poll(300,TimeUnit.MILLISECONDS)).isNull();
            first.sendClose(1000,"done").join(); assertThat(json.readTree(message(b)).get("state").asString()).isEqualTo("background");
        } finally { first.abort(); second.sendClose(1000,"done").join(); third.sendClose(1000,"done").join(); db.update("DELETE FROM memberships WHERE workspace_id=? AND user_id=?",ws,viewer); db.update("DELETE FROM users WHERE id=?",viewer); }
    }


    @Test void demotionRemovesPresenceAndPreventsFurtherUpdates() throws Exception {
        String peer=UUID.randomUUID().toString(); db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",peer,"peer");
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,?,UTC_TIMESTAMP(6))",ws,peer,"MEMBER");
        String access=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(user);
        String peerAccess=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(peer);
        var a=new Listener(); var b=new Listener();
        var first=http.newWebSocketBuilder().header("Authorization","Bearer "+access).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),a).join();
        var second=http.newWebSocketBuilder().header("Authorization","Bearer "+peerAccess).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),b).join();
        String hello="{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"0\"}]}";
        try {
            first.sendText(hello,true).join(); message(a); second.sendText(hello,true).join(); message(b);
            String update="{\"t\":\"presence.update\",\"rid\":\"p\",\"workspaceId\":\""+ws+"\",\"state\":\"active\"}";
            first.sendText(update,true).join(); message(a); message(b);
            boundary.commit(ws,()-> { db.queryForObject("SELECT id FROM workspaces WHERE id=? FOR UPDATE",String.class,ws); db.update("UPDATE memberships SET role=? WHERE workspace_id=? AND user_id=?","VIEWER",ws,user); db.update("UPDATE workspaces SET state_revision=state_revision+1 WHERE id=?",ws); long rev=db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws); return new TeamCommitBoundary.Result<>(true,new TeamCommitBoundary.Change(rev,null,"{\"t\":\"state.changed\",\"workspaceId\":\""+ws+"\",\"stateRevision\":\""+rev+"\",\"resources\":[\"members\"]}")); });
            assertThat(json.readTree(message(a)).get("code").asString()).isEqualTo("forbidden");
            var one=json.readTree(message(b)); var two=json.readTree(message(b));
            assertThat(java.util.Set.of(one.get("t").asString(),two.get("t").asString())).containsExactlyInAnyOrder("presence","state.changed");
            var presence=one.get("t").asString().equals("presence")?one:two; assertThat(presence.get("state").asString()).isEqualTo("offline");
            first.sendText(update,true).join(); assertThat(json.readTree(message(a)).get("code").asString()).isEqualTo("forbidden");
        } finally { first.sendClose(1000,"done").join(); second.sendClose(1000,"done").join(); db.update("DELETE FROM memberships WHERE workspace_id=? AND user_id=?",ws,peer); db.update("DELETE FROM users WHERE id=?",peer); }
    }


    private void changeRole(String role) {
        boundary.commit(ws,() -> {
            db.queryForObject("SELECT id FROM workspaces WHERE id=? FOR UPDATE",String.class,ws);
            db.update("UPDATE memberships SET role=? WHERE workspace_id=? AND user_id=?",role,ws,user);
            db.update("UPDATE workspaces SET state_revision=state_revision+1 WHERE id=?",ws);
            long revision=db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws);
            return new TeamCommitBoundary.Result<>(true,new TeamCommitBoundary.Change(revision,null,"{\"t\":\"state.changed\",\"workspaceId\":\""+ws+"\",\"stateRevision\":\""+revision+"\",\"resources\":[\"members\"]}"));
        });
    }
    private String hello() { return "{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"0\"}]}"; }

    @Test void promotionInvalidatesViewerSubscriptionAndReconnectGetsActivity() throws Exception {
        db.update("UPDATE memberships SET role=? WHERE workspace_id=? AND user_id=?","VIEWER",ws,user);
        String access=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(user);
        var listener=new Listener(); var socket=http.newWebSocketBuilder().header("Authorization","Bearer "+access).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),listener).join();
        try {
            socket.sendText(hello(),true).join(); assertThat(json.readTree(message(listener)).get("subscriptions").get(0).get("status").asString()).isEqualTo("subscribed");
            changeRole("MEMBER"); assertThat(json.readTree(message(listener)).get("code").asString()).isEqualTo("forbidden");
            socket.sendText("{\"t\":\"presence.update\",\"rid\":\"p\",\"workspaceId\":\""+ws+"\",\"state\":\"active\"}",true).join();
            assertThat(json.readTree(message(listener)).get("code").asString()).isEqualTo("forbidden");
        } finally { socket.sendClose(1000,"done").join(); }
        var again=new Listener(); var fresh=http.newWebSocketBuilder().header("Authorization","Bearer "+access).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),again).join();
        try {
            fresh.sendText(hello(),true).join(); assertThat(json.readTree(message(again)).get("subscriptions").get(0).get("status").asString()).isEqualTo("subscribed");
            fresh.sendText("{\"t\":\"presence.update\",\"rid\":\"p\",\"workspaceId\":\""+ws+"\",\"state\":\"active\"}",true).join();
            assertThat(json.readTree(message(again)).get("state").asString()).isEqualTo("active");
        } finally { fresh.sendClose(1000,"done").join(); }
    }

    @Test void promotionBeforeRegistrationSelectsCurrentRole() throws Exception {
        db.update("UPDATE memberships SET role=? WHERE workspace_id=? AND user_id=?","VIEWER",ws,user);
        String access=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(user);
        var listener=new Listener(); var socket=http.newWebSocketBuilder().header("Authorization","Bearer "+access).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),listener).join();
        var entered=new CountDownLatch(1); var release=new CountDownLatch(1);
        try(var pool=Executors.newSingleThreadExecutor()) {
            var promotion=pool.submit(() -> boundary.commit(ws,() -> {
                db.queryForObject("SELECT id FROM workspaces WHERE id=? FOR UPDATE",String.class,ws); entered.countDown();
                try { if(!release.await(10,TimeUnit.SECONDS)) throw new IllegalStateException("timeout"); } catch(InterruptedException e) { throw new IllegalStateException(e); }
                db.update("UPDATE memberships SET role=? WHERE workspace_id=? AND user_id=?","MEMBER",ws,user);
                return new TeamCommitBoundary.Result<>(true,null);
            }));
            assertThat(entered.await(10,TimeUnit.SECONDS)).isTrue(); socket.sendText(hello(),true).join();
            release.countDown(); promotion.get(10,TimeUnit.SECONDS);
            assertThat(json.readTree(message(listener)).get("subscriptions").get(0).get("status").asString()).isEqualTo("subscribed");
            socket.sendText("{\"t\":\"presence.update\",\"rid\":\"p\",\"workspaceId\":\""+ws+"\",\"state\":\"active\"}",true).join();
            assertThat(json.readTree(message(listener)).get("state").asString()).isEqualTo("active");
        } finally { release.countDown(); socket.sendClose(1000,"done").join(); }
    }

    @Test
    @EnabledIfEnvironmentVariable(named="CADORA_MYSQL_OUTAGE_TEST",matches="true")
    void databaseOutageDefersDisconnectAndFailsClosedUntilReconciled() throws Exception {
        String container=System.getenv("CADORA_MYSQL_CONTAINER"); assertThat(container).startsWith("cadora-task-fe7b-");
        String access=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(user);
        var listener=new Listener(); var socket=http.newWebSocketBuilder().header("Authorization","Bearer "+access).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),listener).join();
        String hello="{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"0\"}]}";
        socket.sendText(hello,true).join(); message(listener);
        socket.sendText("{\"t\":\"presence.update\",\"rid\":\"p\",\"workspaceId\":\""+ws+"\",\"state\":\"active\"}",true).join();
        assertThat(json.readTree(message(listener)).get("state").asString()).isEqualTo("active"); assertThat(presence.online(ws,user)).isTrue();
        boolean paused=false;
        try {
            var pause=new ProcessBuilder("docker","pause",container).start(); assertThat(pause.waitFor(10,TimeUnit.SECONDS)).isTrue(); assertThat(pause.exitValue()).isZero(); paused=true;
            socket.sendClose(1000,"done").join();
            long until=System.nanoTime()+TimeUnit.SECONDS.toNanos(8); boolean unavailable=false;
            while(System.nanoTime()<until && !unavailable) { try { presence.online(ws,user); Thread.sleep(50); } catch(PresenceRegistry.Unavailable expected) { unavailable=true; } }
            assertThat(unavailable).isTrue();
            Thread.sleep(2500); // Exceeds the JDBC socket timeout so the first cleanup attempt fails.
            assertThatThrownBy(() -> presence.online(ws,user)).isInstanceOf(PresenceRegistry.Unavailable.class);
        } finally {
            if(paused) { var unpause=new ProcessBuilder("docker","unpause",container).start(); assertThat(unpause.waitFor(10,TimeUnit.SECONDS)).isTrue(); assertThat(unpause.exitValue()).isZero(); }
            socket.abort();
        }
        long until=System.nanoTime()+TimeUnit.SECONDS.toNanos(20); boolean offline=false;
        while(System.nanoTime()<until && !offline) { try { offline=!presence.online(ws,user); if(!offline) Thread.sleep(100); } catch(PresenceRegistry.Unavailable expected) { Thread.sleep(100); } }
        assertThat(offline).isTrue();
        var request=HttpRequest.newBuilder(URI.create("http://localhost:"+port+"/v1/workspaces/"+ws+"/members")).header("Authorization","Bearer "+access).GET().build();
        var response=http.send(request,HttpResponse.BodyHandlers.ofString()); assertThat(response.statusCode()).isEqualTo(200); assertThat(json.readTree(response.body()).get(0).get("online").asBoolean()).isFalse();
    }


    @Test void memberSyncRacingSnapshotIsIncludedOrBuffered() throws Exception {
        String access=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(user);
        var listener=new Listener(); var socket=http.newWebSocketBuilder().header("Authorization","Bearer "+access).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),listener).join();
        try(var pool=Executors.newFixedThreadPool(2)) {
            socket.sendText("{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"1\"}]}",true).join(); message(listener);
            socket.sendText("{\"t\":\"snapshot.subscribe\",\"rid\":\"s\",\"workspaceId\":\""+ws+"\"}",true).join(); String token=json.readTree(message(listener)).get("snapshotToken").asString();
            var snapshotRequest=HttpRequest.newBuilder(URI.create("http://localhost:"+port+"/v1/workspaces/"+ws+"/sync/snapshot")).header("Authorization","Bearer "+access).header("X-Cadora-Snapshot-Token",token).GET().build();
            var updateRequest=HttpRequest.newBuilder(URI.create("http://localhost:"+port+"/v1/workspaces/"+ws+"/members/me/sync")).header("Authorization","Bearer "+access).header("Content-Type","application/json").PUT(HttpRequest.BodyPublishers.ofString("{\"appliedVersion\":0,\"onboarding\":{\"steps\":[],\"services\":[]}}")).build();
            var gate=new CountDownLatch(1); var snapshot=pool.submit(()->{ gate.await(); return http.send(snapshotRequest,HttpResponse.BodyHandlers.ofString()); }); var update=pool.submit(()->{ gate.await(); return http.send(updateRequest,HttpResponse.BodyHandlers.ofString()); }); gate.countDown();
            var response=snapshot.get(10,TimeUnit.SECONDS); assertThat(response.statusCode()).isEqualTo(200); assertThat(update.get(10,TimeUnit.SECONDS).statusCode()).isEqualTo(204);
            var state=json.readTree(response.body()); String revision=state.get("stateRevision").asString(); assertThat(revision).isIn("0","1"); assertThat(state.get("members").get(0).get("onboarding").isNull()).isEqualTo(revision.equals("0"));
            socket.sendText("{\"t\":\"snapshot.apply\",\"rid\":\"a\",\"workspaceId\":\""+ws+"\",\"snapshotToken\":\""+token+"\",\"snapshotSeq\":\"5\",\"stateRevision\":\""+revision+"\"}",true).join();
            if(revision.equals("0")) { var notice=json.readTree(message(listener)); assertThat(notice.get("t").asString()).isEqualTo("state.changed"); assertThat(notice.get("resources").get(0).asString()).isEqualTo("members"); }
            assertThat(json.readTree(message(listener)).get("t").asString()).isEqualTo("snapshot.ready");
        } finally { socket.sendClose(1000,"done").join(); }
    }


    @Test void closingOnlyTeamSubscriptionClearsPresenceOnOpenConnection() throws Exception {
        String access=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(user);
        var listener=new Listener(); var socket=http.newWebSocketBuilder().header("Authorization","Bearer "+access).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),listener).join();
        try {
            String hello="{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"0\"}]}";
            socket.sendText(hello,true).join(); message(listener);
            socket.sendText("{\"t\":\"presence.update\",\"rid\":\"p\",\"workspaceId\":\""+ws+"\",\"state\":\"active\"}",true).join(); message(listener); assertThat(presence.online(ws,user)).isTrue();
            var connectionsField=ExperimentalSocket.class.getDeclaredField("connections"); connectionsField.setAccessible(true);
            var connections=(java.util.Map<?,?>)connectionsField.get(endpoint); Object connection=null;
            for(Object candidate:connections.values()) { var principal=candidate.getClass().getDeclaredField("principal"); principal.setAccessible(true); if(user.equals(principal.get(candidate))) { connection=candidate; break; } }
            assertThat(connection).isNotNull(); var teamsField=connection.getClass().getDeclaredField("teams"); teamsField.setAccessible(true);
            Object subscription=((java.util.Map<?,?>)teamsField.get(connection)).get(ws); assertThat(subscription).isNotNull();
            var close=subscription.getClass().getDeclaredMethod("close"); close.setAccessible(true); close.invoke(subscription);
            assertThat(presence.online(ws,user)).isFalse();
            socket.sendText("{\"t\":\"ping\",\"rid\":\"p\"}",true).join(); assertThat(json.readTree(message(listener)).get("t").asString()).isEqualTo("pong");
        } finally { socket.sendClose(1000,"done").join(); }
    }


    @Test void liveAndRecoveredSubscriptionsReceiveContractNotifications() throws Exception {
        String access=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(user);
        var a=new Listener(); var b=new Listener();
        var first=http.newWebSocketBuilder().header("Authorization","Bearer "+access).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),a).join();
        var second=http.newWebSocketBuilder().header("Authorization","Bearer "+access).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),b).join();
        String prefix="{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"";
        try {
            first.sendText(prefix+"0\"}]}",true).join(); message(a); second.sendText(prefix+"1\"}]}",true).join(); message(b);
            second.sendText("{\"t\":\"snapshot.subscribe\",\"rid\":\"s\",\"workspaceId\":\""+ws+"\"}",true).join(); String token=json.readTree(message(b)).get("snapshotToken").asString();
            var request=HttpRequest.newBuilder(URI.create("http://localhost:"+port+"/v1/workspaces/"+ws+"/sync/snapshot")).header("Authorization","Bearer "+access).header("X-Cadora-Snapshot-Token",token).GET().build();
            assertThat(http.send(request,HttpResponse.BodyHandlers.ofString()).statusCode()).isEqualTo(200);
            second.sendText("{\"t\":\"snapshot.apply\",\"rid\":\"a\",\"workspaceId\":\""+ws+"\",\"snapshotToken\":\""+token+"\",\"snapshotSeq\":\"5\",\"stateRevision\":\"0\"}",true).join(); assertThat(json.readTree(message(b)).get("t").asString()).isEqualTo("snapshot.ready");
            var sync=HttpRequest.newBuilder(URI.create("http://localhost:"+port+"/v1/workspaces/"+ws+"/members/me/sync")).header("Authorization","Bearer "+access).header("Content-Type","application/json").PUT(HttpRequest.BodyPublishers.ofString("{\"appliedVersion\":0,\"onboarding\":{\"steps\":[],\"services\":[]}}")).build();
            assertThat(http.send(sync,HttpResponse.BodyHandlers.ofString()).statusCode()).isEqualTo(204);
            for(var receiver:java.util.List.of(a,b)) { var notice=json.readTree(message(receiver)); assertThat(notice.get("t").asString()).isEqualTo("member.updated"); assertThat(notice.get("userId").asString()).isEqualTo(user); assertThat(com.cadora.server.protocol.ServerWsValidator.valid(notice)).isTrue(); }
            String config="{\"repo\":{\"url\":\"https://github.com/team/repo.git\",\"baseBranch\":\"main\"},\"scripts\":[],\"pinnedTabs\":[],\"materials\":[],\"services\":[],\"aiRules\":null,\"secrets\":[],\"watch\":{\"extraIgnore\":[]}}";
            var update=HttpRequest.newBuilder(URI.create("http://localhost:"+port+"/v1/workspaces/"+ws+"/config")).header("Authorization","Bearer "+access).header("Content-Type","application/json").PUT(HttpRequest.BodyPublishers.ofString("{\"baseVersion\":0,\"summary\":\"setup\",\"config\":"+config+"}")).build();
            assertThat(http.send(update,HttpResponse.BodyHandlers.ofString()).statusCode()).isEqualTo(200);
            for(var receiver:java.util.List.of(a,b)) { var notice=json.readTree(message(receiver)); assertThat(notice.get("t").asString()).isEqualTo("config.updated"); assertThat(notice.get("authorId").asString()).isEqualTo(user); assertThat(notice.get("summary").asString()).isEqualTo("setup"); assertThat(com.cadora.server.protocol.ServerWsValidator.valid(notice)).isTrue(); }
        } finally { first.sendClose(1000,"done").join(); second.sendClose(1000,"done").join(); }
    }


    @Test void viewerReceivesOnlyMinimalConfigNotice() throws Exception {
        String viewer=UUID.randomUUID().toString(); db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",viewer,"viewer"); db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,?,UTC_TIMESTAMP(6))",ws,viewer,"VIEWER");
        String access=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(user), viewerAccess=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(viewer);
        var listener=new Listener(); var socket=http.newWebSocketBuilder().header("Authorization","Bearer "+viewerAccess).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),listener).join();
        try {
            socket.sendText("{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"0\"}]}",true).join(); message(listener);
            String config="{\"repo\":{\"url\":\"https://github.com/team/repo.git\",\"baseBranch\":\"main\"},\"scripts\":[],\"pinnedTabs\":[],\"materials\":[],\"services\":[],\"aiRules\":null,\"secrets\":[],\"watch\":{\"extraIgnore\":[]}}";
            var update=HttpRequest.newBuilder(URI.create("http://localhost:"+port+"/v1/workspaces/"+ws+"/config")).header("Authorization","Bearer "+access).header("Content-Type","application/json").PUT(HttpRequest.BodyPublishers.ofString("{\"baseVersion\":0,\"summary\":\"setup\",\"config\":"+config+"}")).build(); assertThat(http.send(update,HttpResponse.BodyHandlers.ofString()).statusCode()).isEqualTo(200);
            var notice=json.readTree(message(listener)); assertThat(notice.get("t").asString()).isEqualTo("config.updated"); assertThat(notice.propertyNames()).containsExactlyInAnyOrder("t","workspaceId","version");
        } finally { socket.sendClose(1000,"done").join(); db.update("DELETE FROM memberships WHERE workspace_id=? AND user_id=?",ws,viewer); db.update("DELETE FROM users WHERE id=?",viewer); }
    }

}
