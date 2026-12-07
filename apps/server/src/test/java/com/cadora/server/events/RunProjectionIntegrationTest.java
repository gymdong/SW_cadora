package com.cadora.server.events;

import static org.assertj.core.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import com.cadora.server.auth.TokenService;
import com.cadora.server.sync.TeamCommitBoundary;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.UUID;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.NONE)
@EnabledIfEnvironmentVariable(named="CADORA_MYSQL_TEST",matches="true")
class RunProjectionIntegrationTest {
    @Autowired JdbcTemplate db; @Autowired PlatformTransactionManager manager;
    final String user=UUID.randomUUID().toString(), outsider=UUID.randomUUID().toString(), viewer=UUID.randomUUID().toString(), ws=UUID.randomUUID().toString(), run=UUID.randomUUID().toString();
    final String key="test-only-signing-key-at-least-32-bytes"; final JsonMapper json=new JsonMapper();
    EventStore store;
    @BeforeEach void setup() {
        for(String id:new String[]{user,outsider,viewer}) db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",id,"test");
        db.update("INSERT INTO workspaces(id,name,type,created_at) VALUES(?,?,?,UTC_TIMESTAMP(6))",ws,"test","CUSTOM");
        db.update("INSERT INTO memberships(workspace_id,user_id,role,share_task_title,joined_at) VALUES(?,?,'MEMBER',false,UTC_TIMESTAMP(6))",ws,user);
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'MEMBER',UTC_TIMESTAMP(6))",ws,outsider);
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'VIEWER',UTC_TIMESTAMP(6))",ws,viewer);
        store=new EventStore(db,new TransactionTemplate(manager),Clock.systemUTC(),new TeamCommitBoundary(manager));
    }
    @AfterEach void cleanup() { db.update("DELETE FROM workspaces WHERE id=?",ws); db.update("DELETE FROM users WHERE id IN (?,?,?)",user,outsider,viewer); }
    JsonNode event(String owner,String type,String extra) { return json.readTree("{\"id\":\""+UUID.randomUUID()+"\",\"v\":1,\"workspaceId\":\""+ws+"\",\"userId\":\""+owner+"\",\"at\":\"2026-11-25T00:00:00Z\",\"type\":\""+type+"\",\"agentRunId\":\""+run+"\","+extra+"}"); }
    @Test void lateStatusIsAttachedOnlyToOwnerAndDuplicateIsIdempotent() throws Exception {
        var status=event(user,"agent_status","\"status\":\"working\",\"source\":\"hook\""); store.publish(user,status);
        var foreign=event(outsider,"agent_status","\"status\":\"done\",\"source\":\"hook\""); store.publish(outsider,foreign);
        assertThat(store.replay(user,ws,"0",100).events()).extracting(EventStore.Event::seq).containsExactly("1");
        assertThat(store.replay(outsider,ws,"0",100).events()).extracting(EventStore.Event::seq).containsExactly("2");
        assertThat(store.runs(user,ws,false)).isEmpty();
        var start=event(user,"agent_run","\"tool\":\"codex\",\"taskTitle\":\"private\",\"branch\":\"main\",\"status\":\"running\",\"observe\":\"process\"");
        store.publish(user,start); var summary=store.runs(user,ws,true).getFirst();
        assertThat(summary.get("agentStatus").asString()).isEqualTo("working"); assertThat(summary.get("taskTitle").isNull()).isTrue();
        assertThat(store.ownershipConflicts(outsider,ws)).containsExactly(foreign.get("id").asString());
        assertThat(store.ownershipConflicts(user,ws)).isEmpty();
        assertThat(store.replay(user,ws,"0",100).events()).extracting(EventStore.Event::seq).containsExactly("1","3");
        assertThat(store.publish(user,start).duplicate()).isTrue();
        assertThatThrownBy(() -> store.publish(outsider,event(outsider,"agent_activity","\"activity\":\"turn_end\""))).hasMessage("forbidden");
        assertThat(db.queryForObject("SELECT COUNT(*) FROM team_events WHERE workspace_id=?",Integer.class,ws)).isEqualTo(3);
        assertThatThrownBy(() -> store.runs(viewer,ws,false)).hasMessage("forbidden");
        var mvc=MockMvcBuilders.standaloneSetup(new EventController(db,manager,key)).build();
        String token=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(user);
        mvc.perform(get("/v1/workspaces/"+ws+"/events").header("Authorization","Bearer "+token)).andExpect(status().isOk()).andExpect(jsonPath("$[0].seq").value("1")).andExpect(jsonPath("$[1].seq").value("3"));
        mvc.perform(get("/v1/workspaces/"+ws+"/runs").header("Authorization","Bearer "+token).param("active","true")).andExpect(status().isOk()).andExpect(jsonPath("$[0].agentStatus").value("working"));
    }
    @Test void crossTeamRunMismatchRemainsPrivateAndIsReportedOnlyToAuthor() {
        var pending=event(outsider,"agent_status","\"status\":\"working\",\"source\":\"hook\""); store.publish(outsider,pending);
        String second=UUID.randomUUID().toString();
        db.update("INSERT INTO workspaces(id,name,type,created_at) VALUES(?,?,?,UTC_TIMESTAMP(6))",second,"other","CUSTOM");
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'MEMBER',UTC_TIMESTAMP(6))",second,user);
        try {
            var start=(tools.jackson.databind.node.ObjectNode)event(user,"agent_run","\"tool\":\"codex\",\"taskTitle\":null,\"branch\":\"main\",\"status\":\"running\",\"observe\":\"process\""); start.put("workspaceId",second);
            store.publish(user,start);
            assertThat(store.ownershipConflicts(outsider,ws)).containsExactly(pending.get("id").asString());
            assertThat(store.ownershipConflicts(user,ws)).isEmpty();
            assertThat(store.replay(user,ws,"0",100).events()).isEmpty();
        } finally { db.update("DELETE FROM workspaces WHERE id=?",second); }
    }
    @Test void expiredUnverifiedStatusDoesNotReappearWhenRunIsRegistered() {
        store.publish(user,event(user,"agent_status","\"status\":\"working\",\"source\":\"hook\""));
        db.update("UPDATE team_events SET received_at=UTC_TIMESTAMP(6)-INTERVAL 31 DAY WHERE workspace_id=?",ws);
        store.publish(user,event(user,"agent_run","\"tool\":\"codex\",\"taskTitle\":null,\"branch\":\"main\",\"status\":\"running\",\"observe\":\"process\""));
        assertThat(store.runs(user,ws,true).getFirst().get("agentStatus").asString()).isEqualTo("unknown");
    }
    @Test void projectionFailureRollsBackEventDedupAndSequence() {
        db.execute("ALTER TABLE agent_runs ADD CONSTRAINT run_test_failure CHECK (run_status <> 'error')");
        try { assertThatThrownBy(() -> store.publish(user,event(user,"agent_run","\"tool\":\"codex\",\"taskTitle\":null,\"branch\":\"main\",\"status\":\"error\",\"observe\":\"process\""))).isInstanceOf(RuntimeException.class); }
        finally { db.execute("ALTER TABLE agent_runs DROP CHECK run_test_failure"); }
        assertThat(db.queryForObject("SELECT COUNT(*) FROM team_events WHERE workspace_id=?",Integer.class,ws)).isZero();
        assertThat(db.queryForObject("SELECT COUNT(*) FROM event_deduplication WHERE workspace_id=?",Integer.class,ws)).isZero();
        assertThat(db.queryForObject("SELECT last_event_seq FROM workspaces WHERE id=?",Long.class,ws)).isZero();
    }
}
