package com.cadora.server.events;

import static org.assertj.core.api.Assertions.*;
import java.time.*;
import java.util.UUID;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
@EnabledIfEnvironmentVariable(named = "CADORA_MYSQL_TEST", matches = "true")
class EventStoreIntegrationTest {
    @Autowired JdbcTemplate db;
    @Autowired PlatformTransactionManager tm;
    final String user = UUID.randomUUID().toString(), viewer = UUID.randomUUID().toString(), ws = UUID.randomUUID().toString(), other = UUID.randomUUID().toString();
    static final Instant NOW = Instant.parse("2026-11-25T00:00:00Z");
    final JsonMapper json = new JsonMapper();
    EventStore store(Instant time) { return new EventStore(db, new TransactionTemplate(tm), Clock.fixed(time, ZoneOffset.UTC)); }
    JsonNode event(String id, String workspace, String actor) { return json.readTree("""
        {"id":"%s","v":1,"workspaceId":"%s","userId":"%s","at":"2026-11-25T00:00:00Z","type":"agent_run","agentRunId":"%s","tool":"codex","taskTitle":"private title","branch":"main","status":"running","observe":"process"}
        """.formatted(id,workspace,actor, "11111111-1111-4111-8111-111111111111")); }
    @BeforeEach void setup() {
        for (String id : new String[]{user,viewer}) db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",id,"test");
        for (String id : new String[]{ws,other}) db.update("INSERT INTO workspaces(id,name,type,created_at) VALUES(?,?,?,UTC_TIMESTAMP(6))",id,"test","CUSTOM");
        db.update("INSERT INTO memberships(workspace_id,user_id,role,share_task_title,joined_at) VALUES(?,?,'MEMBER',false,UTC_TIMESTAMP(6))",ws,user);
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'VIEWER',UTC_TIMESTAMP(6))",ws,viewer);
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'MEMBER',UTC_TIMESTAMP(6))",other,user);
    }
    @AfterEach void cleanup() { db.update("DELETE FROM workspaces WHERE id IN (?,?)",ws,other); db.update("DELETE FROM users WHERE id IN (?,?)",user,viewer); }
    @Test void commitDedupPrivacyAndRetention() {
        var service = store(NOW); String id = UUID.randomUUID().toString(); JsonNode e = event(id,ws,user);
        assertThat(service.publish(user,e)).isEqualTo(new EventStore.Ack("1",false));
        assertThat(db.queryForObject("SELECT COUNT(*) FROM team_events WHERE workspace_id=?",Integer.class,ws)).isEqualTo(1);
        assertThat(service.publish(user,e)).isEqualTo(new EventStore.Ack("1",true));
        assertThat(service.replay(user,ws,"0",100).events().getFirst().event().get("taskTitle").isNull()).isTrue();
        assertThatThrownBy(() -> service.publish(user,event(id,other,user))).hasMessage("event_id_conflict");
        assertThatThrownBy(() -> service.publish(viewer,event(UUID.randomUUID().toString(),ws,viewer))).hasMessage("forbidden");
        assertThatThrownBy(() -> service.replay(user,other,"-1",100)).hasMessage("invalid_request");
        assertThatThrownBy(() -> service.replay(viewer,ws,"0",100)).hasMessage("forbidden");
        assertThatThrownBy(() -> service.replay(viewer,other,"0",100)).hasMessage("forbidden");
        assertThatThrownBy(() -> service.publish(viewer,e)).hasMessage("forbidden");
        var secret = (tools.jackson.databind.node.ObjectNode) event(UUID.randomUUID().toString(),ws,user); secret.put("prompt","secret");
        assertThatThrownBy(() -> service.publish(user,secret)).hasMessage("privacy_violation");
        var late = store(NOW.plus(Duration.ofDays(31))); late.prune(ws);
        assertThat(late.replay(user,ws,"0",100).historyTruncated()).isTrue();
        assertThat(late.publish(user,e)).isEqualTo(new EventStore.Ack("1",true));
        assertThat(store(NOW.plus(Duration.ofDays(91))).publish(user,e).duplicate()).isTrue();
        store(NOW.plus(Duration.ofDays(91))).prune(ws);
        assertThat(store(NOW.plus(Duration.ofDays(91))).publish(user,e)).isEqualTo(new EventStore.Ack("2",false));
    }
    @Test void concurrentPublishesSerializeAndRollbackLeavesNoAck() throws Exception {
        var service = store(NOW); var gate = new CountDownLatch(1);
        try (var pool = Executors.newFixedThreadPool(8)) {
            var futures = new java.util.ArrayList<Future<EventStore.Ack>>();
            for (int i=0;i<8;i++) futures.add(pool.submit(() -> { gate.await(); return service.publish(user,event(UUID.randomUUID().toString(),ws,user)); }));
            gate.countDown();
            var seqs = new java.util.HashSet<String>(); for (var f : futures) seqs.add(f.get(15,TimeUnit.SECONDS).seq());
            assertThat(seqs).containsExactlyInAnyOrder("1","2","3","4","5","6","7","8");
            assertThat(service.replay(user,ws,"3",100).events()).extracting(EventStore.Event::seq).containsExactly("4","5","6","7","8");
        }
        db.execute("ALTER TABLE team_events ADD CONSTRAINT event_test_failure CHECK (seq <= 8)");
        try { assertThatThrownBy(() -> service.publish(user,event(UUID.randomUUID().toString(),ws,user))).isInstanceOf(RuntimeException.class); }
        finally { db.execute("ALTER TABLE team_events DROP CHECK event_test_failure"); }
        assertThat(db.queryForObject("SELECT last_event_seq FROM workspaces WHERE id=?",Long.class,ws)).isEqualTo(8L);
        assertThat(db.queryForObject("SELECT COUNT(*) FROM event_deduplication WHERE workspace_id=?",Integer.class,ws)).isEqualTo(8);
        var expired = store(NOW.plus(Duration.ofDays(31))); expired.prune(ws);
        assertThatThrownBy(() -> expired.replay(user,ws,"1",100)).hasMessage("cursor_expired");
        assertThat(expired.replay(user,ws,"8",100).events()).isEmpty();
    }
}
