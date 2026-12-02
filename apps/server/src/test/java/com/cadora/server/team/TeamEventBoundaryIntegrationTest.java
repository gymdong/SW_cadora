package com.cadora.server.team;

import static org.assertj.core.api.Assertions.*;
import com.cadora.server.auth.TokenService;
import com.cadora.server.events.EventStore;
import com.cadora.server.sync.TeamCommitBoundary;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.NONE)
@EnabledIfEnvironmentVariable(named="CADORA_MYSQL_TEST",matches="true")
class TeamEventBoundaryIntegrationTest {
    @Autowired JdbcTemplate db;
    @Autowired PlatformTransactionManager manager;
    final JsonMapper json = new JsonMapper();
    final String user = UUID.randomUUID().toString(), ws = UUID.randomUUID().toString();
    static final String KEY = "test-only-signing-key-at-least-32-bytes";
    TeamCommitBoundary boundary;
    TeamController teams;
    EventStore events;
    String authorization;
    @BeforeEach void setup() {
        db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",user,"test");
        db.update("INSERT INTO workspaces(id,name,type,created_at) VALUES(?,?,?,UTC_TIMESTAMP(6))",ws,"test","DEV_TEAM");
        db.update("INSERT INTO memberships(workspace_id,user_id,role,share_task_title,joined_at) VALUES(?,?,'LEADER',false,UTC_TIMESTAMP(6))",ws,user);
        boundary = new TeamCommitBoundary(manager);
        teams = new TeamController(db,manager,KEY,boundary);
        events = new EventStore(db,new TransactionTemplate(manager),Clock.systemUTC(),boundary);
        authorization = "Bearer " + new TokenService(KEY.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(user);
    }
    @AfterEach void cleanup() { db.update("DELETE FROM workspaces WHERE id=?",ws); db.update("DELETE FROM users WHERE id=?",user); }
    @Test void configAndEventCommitInOneOrderAndDuplicateDoesNotNotify() throws Exception {
        var event = json.readTree("""
          {"id":"%s","v":1,"workspaceId":"%s","userId":"%s","at":"2026-11-25T00:00:00Z","type":"agent_run","agentRunId":"11111111-1111-4111-8111-111111111111","tool":"codex","taskTitle":"private","branch":"main","status":"running","observe":"process"}
          """.formatted(UUID.randomUUID(),ws,user));
        var config = json.readTree("""
          {"baseVersion":0,"config":{"repo":null,"scripts":[],"pinnedTabs":[],"materials":[],"services":[],"aiRules":null,"secrets":[],"watch":{"extraIgnore":[]}},"summary":"initial"}
          """);
        List<TeamCommitBoundary.Change> changes = Collections.synchronizedList(new ArrayList<>());
        try (var sub = boundary.subscribe(ws,new TeamCommitBoundary.Observer() {
            public void committed(TeamCommitBoundary.Change change) { changes.add(change); }
            public void failed() { throw new AssertionError("delivery failed"); }
        }); var pool = Executors.newFixedThreadPool(2)) {
            var start = new CountDownLatch(1);
            var eventResult = pool.submit(() -> { start.await(); return events.publish(user,event); });
            var configResult = pool.submit(() -> { start.await(); return teams.putConfig(authorization,ws,config); });
            start.countDown(); assertThat(eventResult.get(15,TimeUnit.SECONDS).seq()).isEqualTo("1");
            assertThat(configResult.get(15,TimeUnit.SECONDS)).containsEntry("version",1);
            assertThat(changes).extracting(TeamCommitBoundary.Change::revision).containsExactly(1L,2L);
            var eventChange = changes.stream().filter(c -> c.eventSeq()!=null).findFirst().orElseThrow();
            assertThat(json.readTree(eventChange.message()).get("event").get("taskTitle").isNull()).isTrue();
            assertThat(changes.stream().filter(c -> c.eventSeq()==null).findFirst().orElseThrow().message()).contains("state.changed", "config");
            assertThat(events.publish(user,event).duplicate()).isTrue();
            assertThat(changes).hasSize(2);
            assertThat(db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws)).isEqualTo(2L);
            assertThatThrownBy(() -> teams.putConfig(authorization,ws,config)).isInstanceOf(TeamController.Failure.class);
            assertThat(changes).hasSize(2);
        }
    }
    @Test void roleAndPrivacyChangesNotifyOnceAndRecheckPermissions() throws Exception {
        String member=UUID.randomUUID().toString();
        db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",member,"test");
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'MEMBER',UTC_TIMESTAMP(6))",ws,member);
        List<TeamCommitBoundary.Change> changes = new ArrayList<>();
        try (var sub = boundary.subscribe(ws,new TeamCommitBoundary.Observer() {
            public void committed(TeamCommitBoundary.Change change) { changes.add(change); }
            public void failed() { throw new AssertionError("delivery failed"); }
        })) {
            var viewer=json.readTree("{\"role\":\"VIEWER\"}");
            teams.changeRole(authorization,ws,member,viewer);
            teams.changeRole(authorization,ws,member,viewer);
            teams.privacyUpdate(authorization,ws,json.readTree("{\"shareTaskTitle\":true}"));
            teams.removeMember(authorization,ws,member);
            assertThat(changes).extracting(TeamCommitBoundary.Change::revision).containsExactly(1L,2L,3L);
            assertThat(changes).allSatisfy(c -> assertThat(c.message()).contains("members"));
            assertThatThrownBy(() -> events.replay(member,ws,"0",100)).hasMessage("forbidden");
        } finally { db.update("DELETE FROM memberships WHERE workspace_id=? AND user_id=?",ws,member); db.update("DELETE FROM users WHERE id=?",member); }
    }

}
