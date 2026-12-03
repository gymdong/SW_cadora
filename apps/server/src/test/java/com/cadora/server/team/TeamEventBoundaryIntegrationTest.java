package com.cadora.server.team;

import static org.assertj.core.api.Assertions.*;
import com.cadora.server.auth.TokenService;
import com.cadora.server.events.EventStore;
import com.cadora.server.sync.TeamCommitBoundary;
import com.cadora.server.sync.ActivitySubscriptions;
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

    @Test void inviteAndSyncAreIdempotentAndRevocationInvalidatesSubscriber() throws Exception {
        String joining=UUID.randomUUID().toString();
        db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",joining,"test");
        String memberAuth="Bearer " + new TokenService(KEY.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(joining);
        var invitation=(TeamController.Invitation)teams.invite(authorization,ws,json.readTree("{\"role\":\"MEMBER\",\"expiresInHours\":1}")).getBody();
        List<TeamCommitBoundary.Change> notices=new ArrayList<>();
        TeamCommitBoundary.Observer observer=new TeamCommitBoundary.Observer() {
            public void committed(TeamCommitBoundary.Change c) { notices.add(c); }
            public void failed() { notices.add(null); }
        };
        try {
            assertThatThrownBy(() -> boundary.subscribeAuthorized(ws,observer,() -> roleAllowed(joining))).isInstanceOf(SecurityException.class);
            teams.accept(memberAuth,invitation.code(),json.readTree("{}"));
            assertThat(db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws)).isEqualTo(1L);
            teams.accept(memberAuth,invitation.code(),json.readTree("{}"));
            assertThat(db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws)).isEqualTo(1L);
            try (var sub=boundary.subscribeAuthorized(ws,observer,() -> roleAllowed(joining))) {
                var sync=json.readTree("{\"appliedVersion\":0,\"onboarding\":{\"steps\":[],\"services\":[]}}");
                teams.sync(memberAuth,ws,sync); teams.sync(memberAuth,ws,sync);
                assertThat(notices).hasSize(1);
                assertThat(notices.getFirst().revision()).isEqualTo(2L);
                teams.changeRole(authorization,ws,joining,json.readTree("{\"role\":\"VIEWER\"}"));
                assertThat(notices).hasSize(2); assertThat(notices.getLast()).isNull();
                teams.privacyUpdate(authorization,ws,json.readTree("{\"shareTaskTitle\":true}"));
                assertThat(notices).hasSize(2);
            }
        } finally {
            db.update("DELETE FROM invites WHERE workspace_id=?",ws);
            db.update("DELETE FROM memberships WHERE workspace_id=? AND user_id=?",ws,joining);
            db.update("DELETE FROM users WHERE id=?",joining);
        }
    }
    @Test void patchSerializesWithTeamChangesAndRejectsUnauthorizedWrites() throws Exception {
        String outsider=UUID.randomUUID().toString();
        db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",outsider,"outsider");
        String outsiderAuth="Bearer " + new TokenService(KEY.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(outsider);
        var patch=json.readTree("{\"name\":\"renamed\",\"discordUrl\":\"https://example.test\"}");
        var changes=Collections.synchronizedList(new ArrayList<TeamCommitBoundary.Change>());
        try (var sub=boundary.subscribe(ws,new TeamCommitBoundary.Observer() {
            public void committed(TeamCommitBoundary.Change c) { changes.add(c); }
            public void failed() { throw new AssertionError("delivery failed"); }
        }); var pool=Executors.newFixedThreadPool(2)) {
            assertThatThrownBy(() -> teams.patch(outsiderAuth,ws,patch)).isInstanceOf(TeamController.Failure.class);
            assertThat(db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws)).isZero();
            var gate=new CountDownLatch(1);
            var a=pool.submit(() -> { gate.await(); return teams.patch(authorization,ws,patch); });
            var b=pool.submit(() -> { gate.await(); return teams.privacyUpdate(authorization,ws,json.readTree("{\"shareTaskTitle\":true}")); });
            gate.countDown(); assertThat(a.get(15,TimeUnit.SECONDS).name()).isEqualTo("renamed"); b.get(15,TimeUnit.SECONDS);
            assertThat(db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws)).isEqualTo(2L);
            assertThat(changes).hasSize(1);
            assertThat(changes.getFirst().revision()).isIn(1L,2L);
            teams.patch(authorization,ws,patch);
            assertThat(db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws)).isEqualTo(2L);
            assertThatThrownBy(() -> teams.patch(authorization,ws,json.readTree("{\"name\":\"bad\",\"discordUrl\":\"https://user:pass@example.test\"}"))).isInstanceOf(TeamController.Failure.class);
            assertThat(db.queryForObject("SELECT name FROM workspaces WHERE id=?",String.class,ws)).isEqualTo("renamed");
            assertThat(db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws)).isEqualTo(2L);
            db.update("UPDATE workspaces SET state_revision=? WHERE id=?",Long.MAX_VALUE,ws);
            assertThatThrownBy(() -> teams.patch(authorization,ws,json.readTree("{\"name\":\"rollback\"}"))).isInstanceOf(RuntimeException.class);
            assertThat(db.queryForObject("SELECT name FROM workspaces WHERE id=?",String.class,ws)).isEqualTo("renamed");
            assertThat(changes).hasSize(1);
        } finally { db.update("DELETE FROM users WHERE id=?",outsider); }
    }

    private boolean roleAllowed(String id) {
        // The registration transaction holds this row lock until the observer is installed.
        db.queryForObject("SELECT id FROM workspaces WHERE id=? FOR UPDATE",String.class,ws);
        return db.queryForObject("SELECT COUNT(*) FROM memberships WHERE workspace_id=? AND user_id=? AND role IN ('LEADER','MEMBER')",Integer.class,ws,id)>0;
    }

    @Test void realTokenSubscriptionIsInvalidatedAfterTeamDeletion() throws Exception {
        var subscriptions=new ActivitySubscriptions(boundary,db,KEY);
        var notifications=new ArrayList<String>();
        var observer=new TeamCommitBoundary.Observer() {
            public void committed(TeamCommitBoundary.Change change) { notifications.add("change"); }
            public void failed() { notifications.add("closed"); }
        };
        String access=authorization.substring(7);
        assertThatThrownBy(() -> subscriptions.subscribe(ws,"invalid-token",observer)).isInstanceOf(SecurityException.class);
        String outsider=new TokenService(KEY.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(UUID.randomUUID().toString());
        assertThatThrownBy(() -> subscriptions.subscribe(ws,outsider,observer)).isInstanceOf(SecurityException.class);
        try (var registered=subscriptions.subscribe(ws,access,observer)) {
            teams.privacyUpdate(authorization,ws,json.readTree("{\"shareTaskTitle\":true}"));
            assertThat(notifications).containsExactly("change");
            teams.delete(authorization,ws);
            assertThat(notifications).containsExactly("change","closed");
            assertThatThrownBy(() -> subscriptions.subscribe(ws,access,observer)).isInstanceOf(SecurityException.class);
        }
    }

}
