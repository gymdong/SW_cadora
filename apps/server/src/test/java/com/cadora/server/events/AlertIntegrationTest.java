package com.cadora.server.events;

import static org.assertj.core.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import com.cadora.server.auth.TokenService;
import com.cadora.server.sync.TeamCommitBoundary;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.NONE)
@EnabledIfEnvironmentVariable(named="CADORA_MYSQL_TEST",matches="true")
class AlertIntegrationTest {
    @Autowired JdbcTemplate db; @Autowired PlatformTransactionManager manager;
    final String actor=UUID.randomUUID().toString(),recipient=UUID.randomUUID().toString(),viewer=UUID.randomUUID().toString(),ws=UUID.randomUUID().toString();
    final String key="test-only-signing-key-at-least-32-bytes"; final JsonMapper json=new JsonMapper(); TeamCommitBoundary boundary; EventStore events; AlertStore alerts;
    @BeforeEach void setup() {
        for(String user:List.of(actor,recipient,viewer)) db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",user,"test");
        db.update("INSERT INTO workspaces(id,name,type,config_version,created_at) VALUES(?,?,?,1,UTC_TIMESTAMP(6))",ws,"test","DEV_TEAM");
        for(String user:List.of(actor,recipient)) db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'MEMBER',UTC_TIMESTAMP(6))",ws,user);
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'VIEWER',UTC_TIMESTAMP(6))",ws,viewer);
        db.update("INSERT INTO config_versions(workspace_id,version,config,author_id,summary,created_at) VALUES(?,1,?,?,?,UTC_TIMESTAMP(6))",ws,"{\"repo\":{\"baseBranch\":\"main\"}}",actor,"");
        boundary=new TeamCommitBoundary(manager); events=new EventStore(db,new TransactionTemplate(manager),Clock.systemUTC(),boundary); alerts=new AlertStore(db,manager,boundary,Clock.systemUTC());
    }
    @AfterEach void cleanup() { db.update("DELETE FROM workspaces WHERE id=?",ws); for(String user:List.of(actor,recipient,viewer)) db.update("DELETE FROM users WHERE id=?",user); }
    tools.jackson.databind.node.ObjectNode start() { return (tools.jackson.databind.node.ObjectNode)json.readTree("{\"id\":\""+UUID.randomUUID()+"\",\"v\":1,\"workspaceId\":\""+ws+"\",\"userId\":\""+recipient+"\",\"at\":\"2026-11-25T00:00:00Z\",\"type\":\"agent_run\",\"agentRunId\":\""+UUID.randomUUID()+"\",\"tool\":\"codex\",\"taskTitle\":null,\"branch\":\"main\",\"status\":\"running\",\"observe\":\"process\"}"); }
    tools.jackson.databind.node.ObjectNode change() { return (tools.jackson.databind.node.ObjectNode)json.readTree("{\"id\":\""+UUID.randomUUID()+"\",\"v\":1,\"workspaceId\":\""+ws+"\",\"userId\":\""+actor+"\",\"at\":\"2026-11-25T00:00:00Z\",\"type\":\"file_change\",\"agentRunId\":null,\"tool\":null,\"taskTitle\":null,\"branch\":\"feature\",\"relativePath\":\"prisma/schema.prisma\",\"changeType\":\"modified\",\"category\":\"db-schema\",\"source\":\"watcher\"}"); }
    @Test void eventCreatesRecipientOnlyAlertWithDurableEvidenceAndFeedback() throws Exception {
        events.publish(recipient,start()); var event=change(); events.publish(actor,event); events.publish(actor,event);
        var second=change(); events.publish(actor,second);
        var list=alerts.list(recipient,ws,Set.of("NEW")); assertThat(list).hasSize(1);
        var alert=list.getFirst(); String id=alert.get("id").asString(); assertThat(alert.get("type").asString()).isEqualTo("db");
        assertThat(alerts.list(actor,ws,Set.of())).isEmpty(); assertThatThrownBy(() -> alerts.list(viewer,ws,Set.of())).hasMessage("forbidden");
        assertThatThrownBy(() -> alerts.evidence(actor,id)).hasMessage("not_found");
        db.update("DELETE FROM team_events WHERE workspace_id=? AND seq=2",ws);
        assertThat(alerts.evidence(recipient,id)).hasSize(1); assertThat(alerts.evidence(recipient,id).getFirst().get("id").asString()).isEqualTo(event.get("id").asString());
        assertThat(alerts.action(recipient,id,"dismiss").get("status").asString()).isEqualTo("dismissed");
        assertThat(alerts.action(recipient,id,"dismiss").get("status").asString()).isEqualTo("dismissed");
        assertThatThrownBy(() -> alerts.action(recipient,id,"handled")).hasMessage("alert_state_conflict");
        alerts.feedback(recipient,id,true,"useful"); assertThat(db.queryForObject("SELECT feedback FROM alerts WHERE id=?",Boolean.class,id)).isTrue();
        var mvc=MockMvcBuilders.standaloneSetup(new AlertController(db,manager,boundary,key)).build();
        String token=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(recipient);
        mvc.perform(get("/v1/workspaces/"+ws+"/alerts").header("Authorization","Bearer "+token).param("status","DISMISSED")).andExpect(status().isOk()).andExpect(jsonPath("$[0].id").value(id));
        mvc.perform(post("/v1/alerts/"+id+"/feedback").header("Authorization","Bearer "+token).contentType("application/json").content("{\"useful\":false}")).andExpect(status().isNoContent());
        String actorToken=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(actor);
        String viewerToken=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(viewer);
        mvc.perform(get("/v1/alerts/"+id+"/evidence").header("Authorization","Bearer "+actorToken)).andExpect(status().isNotFound());
        mvc.perform(get("/v1/workspaces/"+ws+"/alerts").header("Authorization","Bearer "+viewerToken)).andExpect(status().isForbidden());
        mvc.perform(post("/v1/alerts/"+id+"/actions").header("Authorization","Bearer "+actorToken).contentType("application/json").content("{\"action\":\"dismiss\"}")).andExpect(status().isNotFound());
        mvc.perform(get("/v1/workspaces/"+ws+"/alerts").header("Authorization","Bearer "+token).param("status","new")).andExpect(status().isBadRequest());
        db.update("UPDATE alerts SET created_at=UTC_TIMESTAMP(6)-INTERVAL 31 DAY WHERE id=?",id);
        assertThat(alerts.list(recipient,ws,Set.of())).isEmpty(); assertThatThrownBy(() -> alerts.action(recipient,id,"dismiss")).hasMessage("not_found");
        new EventRetention(db,manager).pruneExpired(); assertThat(db.queryForObject("SELECT COUNT(*) FROM alerts WHERE id=?",Integer.class,id)).isZero(); assertThat(db.queryForObject("SELECT COUNT(*) FROM alert_evidence WHERE alert_id=?",Integer.class,id)).isZero();
    }
    @Test void alertFailureRollsBackEventAndDedup() {
        events.publish(recipient,start());
        db.execute("ALTER TABLE alerts ADD CONSTRAINT alert_test_failure CHECK (status <> 'new')");
        try { assertThatThrownBy(() -> events.publish(actor,change())).isInstanceOf(RuntimeException.class); }
        finally { db.execute("ALTER TABLE alerts DROP CHECK alert_test_failure"); }
        assertThat(db.queryForObject("SELECT COUNT(*) FROM team_events WHERE workspace_id=?",Integer.class,ws)).isEqualTo(1);
        assertThat(db.queryForObject("SELECT COUNT(*) FROM event_deduplication WHERE workspace_id=?",Integer.class,ws)).isEqualTo(1);
        assertThat(db.queryForObject("SELECT last_event_seq FROM workspaces WHERE id=?",Long.class,ws)).isEqualTo(1L);
    }
}
