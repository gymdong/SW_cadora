package com.cadora.server.sync;

import static org.assertj.core.api.Assertions.*;
import com.cadora.server.auth.TokenService;
import java.net.URI;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT,properties={"cadora.sync.experimental-socket=true","cadora.auth.signing-key=test-only-signing-key-at-least-32-bytes"})
@EnabledIfEnvironmentVariable(named="CADORA_MYSQL_TEST",matches="true")
class SnapshotUnavailableIntegrationTest {
    @LocalServerPort int port; @Autowired JdbcTemplate db;
    String user=UUID.randomUUID().toString(), ws=UUID.randomUUID().toString();
    @BeforeEach void setup() {
        db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",user,"test");
        db.update("INSERT INTO workspaces(id,name,type,last_event_seq,deleted_event_seq,created_at) VALUES(?,?,?,5,5,UTC_TIMESTAMP(6))",ws,"test","CUSTOM");
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'LEADER',UTC_TIMESTAMP(6))",ws,user);
    }
    @AfterEach void cleanup() { db.update("DELETE FROM workspaces WHERE id=?",ws); db.update("DELETE FROM users WHERE id=?",user); }
    @Test void realServerReturnsUnavailableWithoutCompleteStateProvider() throws Exception {
        String token=new TokenService("test-only-signing-key-at-least-32-bytes".getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(user);
        var http=HttpClient.newHttpClient(); var listener=new ExperimentalSocketIntegrationTest.Listener();
        var socket=http.newWebSocketBuilder().header("Authorization","Bearer "+token).buildAsync(URI.create("ws://localhost:"+port+"/v1/ws"),listener).join();
        socket.sendText("{\"t\":\"hello\",\"rid\":\"h\",\"client\":{\"app\":\"desktop\",\"version\":\"1\",\"os\":\"win32\"},\"workspaces\":[{\"id\":\""+ws+"\",\"afterSeq\":\"1\"}]}",true).join();
        var json=new JsonMapper(); assertThat(json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("subscriptions").get(0).get("status").asString()).isEqualTo("recovery_required");
        socket.sendText("{\"t\":\"snapshot.subscribe\",\"rid\":\"s\",\"workspaceId\":\""+ws+"\"}",true).join();
        String recovery=json.readTree(listener.messages.poll(5,TimeUnit.SECONDS)).get("snapshotToken").asString();
        var request=HttpRequest.newBuilder(URI.create("http://localhost:"+port+"/v1/workspaces/"+ws+"/sync/snapshot")).header("Authorization","Bearer "+token).header("X-Cadora-Snapshot-Token",recovery).GET().build();
        var response=http.send(request,HttpResponse.BodyHandlers.ofString()); assertThat(response.statusCode()).isEqualTo(503); assertThat(json.readTree(response.body()).get("error").get("code").asString()).isEqualTo("service_unavailable");
        socket.sendClose(1000,"done").join();
    }
}
