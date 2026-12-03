package com.cadora.server.team;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.cadora.server.auth.TokenService;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.*;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.NONE)
@EnabledIfEnvironmentVariable(named="CADORA_MYSQL_TEST",matches="true")
class TeamIntegrationTest {
    @Autowired JdbcTemplate db;
    @Autowired PlatformTransactionManager manager;
    private static final String KEY="test-only-signing-key-at-least-32-bytes";
    private final JsonMapper json=new JsonMapper();
    private final String a=UUID.randomUUID().toString(),b=UUID.randomUUID().toString(),c=UUID.randomUUID().toString();
    private TeamController api;
    private String authA,authB,authC,ws;
    private JsonNode node(String jsonText) {return json.readTree(jsonText);}
    private static final String CONFIG="{\"repo\":null,\"scripts\":[],\"pinnedTabs\":[],\"materials\":[],\"services\":[],\"aiRules\":null,\"secrets\":[{\"name\":\"DB_PASSWORD\"}],\"watch\":{\"extraIgnore\":[]}}";
    @BeforeEach void setup() {
        api=new TeamController(db,manager,KEY); var token=new TokenService(KEY.getBytes(StandardCharsets.UTF_8),Clock.systemUTC());
        for(String user:List.of(a,b,c))db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",user,"test");
        authA="Bearer "+token.issueAccessToken(a);authB="Bearer "+token.issueAccessToken(b);authC="Bearer "+token.issueAccessToken(c);
        ws=((TeamController.Workspace)api.create(authA,node("{\"name\":\" Team \",\"type\":\"DEV_TEAM\"}")).getBody()).id();
    }
    @AfterEach void cleanup() {db.update("DELETE FROM workspaces WHERE id=?",ws);for(String user:List.of(a,b,c))db.update("DELETE FROM users WHERE id=?",user);}
    @Test void inviteRaceViewerFilteringAndLastLeader() throws Exception {
        assertThat(ws).matches("c[a-z0-9]{24}");
        assertThat(api.get(authA,ws).myRole()).isEqualTo("LEADER");
        assertThatThrownBy(()->api.removeMember(authA,ws,a)).isInstanceOf(TeamController.Failure.class).satisfies(e->assertThat(((TeamController.Failure)e).code).isEqualTo("last_leader"));
        var invitation=(TeamController.Invitation)api.invite(authA,ws,node("{\"role\":\"VIEWER\",\"expiresInHours\":1}")).getBody();
        assertThat(invitation.id()).matches("c[a-z0-9]{24}");
        try(var pool=Executors.newFixedThreadPool(2)) {
            var gate=new CountDownLatch(1);
            var one=pool.submit(()->acceptAfter(gate,authB,invitation.code()));
            var two=pool.submit(()->acceptAfter(gate,authC,invitation.code()));
            gate.countDown(); var result=List.of(one.get(10,TimeUnit.SECONDS),two.get(10,TimeUnit.SECONDS));
            assertThat(result).containsExactlyInAnyOrder("ok","invite_already_used");
            String winner=result.getFirst().equals("ok")?authB:authC, loser=result.getFirst().equals("ok")?authC:authB;
            assertThat(api.list(winner)).hasSize(1);assertThat(api.list(loser)).isEmpty();
            assertThatThrownBy(()->api.members(winner,ws)).isInstanceOf(TeamController.Failure.class).satisfies(e->assertThat(((TeamController.Failure)e).code).isEqualTo("forbidden"));
            api.putConfig(authA,ws,node("{\"baseVersion\":0,\"config\":"+CONFIG+",\"summary\":\"Initial\"}"));
            assertThat(api.currentConfig(winner,ws).config().propertyNames()).containsExactlyInAnyOrder("repo","pinnedTabs","materials","services");
            db.update("UPDATE invites SET revoked_at=UTC_TIMESTAMP(6),expires_at=UTC_TIMESTAMP(6) WHERE id=?",invitation.id());
            assertThat(api.accept(winner,invitation.code(),node("{}")) .config().config().propertyNames()).containsExactlyInAnyOrder("repo","pinnedTabs","materials","services");
            assertThatThrownBy(()->api.accept(loser,invitation.code(),node("{}"))).isInstanceOf(TeamController.Failure.class).satisfies(e->assertThat(((TeamController.Failure)e).code).isEqualTo("invite_already_used"));
        }
    }
    private String acceptAfter(CountDownLatch gate,String auth,String code) throws InterruptedException {gate.await();try{api.accept(auth,code,node("{}"));return "ok";}catch(TeamController.Failure e){return e.code;}}
    @Test void configRaceLeavesOneVersionAndReportsConflict() throws Exception {
        var payload=node("{\"baseVersion\":0,\"config\":"+CONFIG+",\"summary\":\"Initial\"}");
        try(var pool=Executors.newFixedThreadPool(2)) {var gate=new CountDownLatch(1);var one=pool.submit(()->putAfter(gate,payload));var two=pool.submit(()->putAfter(gate,payload));gate.countDown();
            assertThat(List.of(one.get(10,TimeUnit.SECONDS),two.get(10,TimeUnit.SECONDS))).containsExactlyInAnyOrder("ok","config_conflict");}
        assertThat(api.currentConfig(authA,ws).version()).isEqualTo(1);
        assertThat(api.history(authA,ws,20)).hasSize(1);
        api.putConfig(authA,ws,node("{\"baseVersion\":1,\"config\":"+CONFIG+",\"summary\":\"Second\"}"));
        assertThat(api.getConfig(authA,ws,1).version()).isEqualTo(1);
        assertThat(api.history(authA,ws,20)).extracting(TeamController.History::version).containsExactly(2,1);
    }
    private String putAfter(CountDownLatch gate,JsonNode payload) throws InterruptedException {gate.await();try{api.putConfig(authA,ws,payload);return "ok";}catch(TeamController.Failure e){return e.code;}}
    @Test void existingMemberKeepsRoleExpiredInvitesFailAndSyncIsStored() {
        var memberInvite=(TeamController.Invitation)api.invite(authA,ws,node("{\"role\":\"MEMBER\",\"expiresInHours\":1}")).getBody();
        api.accept(authB,memberInvite.code(),node("{}"));
        var viewerInvite=(TeamController.Invitation)api.invite(authA,ws,node("{\"role\":\"VIEWER\",\"expiresInHours\":1}")).getBody();
        api.accept(authB,viewerInvite.code(),node("{}"));assertThat(api.get(authB,ws).myRole()).isEqualTo("MEMBER");
        assertThatThrownBy(()->api.putConfig(authB,ws,node("{\"baseVersion\":0,\"config\":"+CONFIG+",\"summary\":\"Initial\"}"))).isInstanceOf(TeamController.Failure.class).satisfies(e->assertThat(((TeamController.Failure)e).code).isEqualTo("forbidden"));
        api.putConfig(authA,ws,node("{\"baseVersion\":0,\"config\":"+CONFIG+",\"summary\":\"Initial\"}"));
        api.sync(authB,ws,node("{\"appliedVersion\":1,\"onboarding\":{\"steps\":[{\"id\":\"clone\",\"status\":\"done\"}],\"services\":[{\"id\":\"git\",\"done\":true}]}}"));
        assertThat(api.members(authA,ws)).filteredOn(m->m.userId().equals(b)).singleElement().satisfies(m->{assertThat(m.appliedVersion()).isEqualTo(1);assertThat(m.onboarding().get("services").size()).isEqualTo(1);});
        assertThatThrownBy(()->api.sync(authB,ws,node("{\"appliedVersion\":2,\"onboarding\":{\"steps\":[],\"services\":[]}}"))).isInstanceOf(TeamController.Failure.class).satisfies(e->assertThat(((TeamController.Failure)e).code).isEqualTo("invalid_request"));
        var expired=(TeamController.Invitation)api.invite(authA,ws,node("{\"role\":\"MEMBER\",\"expiresInHours\":1}")).getBody();
        db.update("UPDATE invites SET expires_at=UTC_TIMESTAMP(6) WHERE id=?",expired.id());
        assertThatThrownBy(()->api.accept(authC,expired.code(),node("{}"))).isInstanceOf(TeamController.Failure.class).satisfies(e->assertThat(((TeamController.Failure)e).code).isEqualTo("invite_expired"));
        assertThat(api.list(authC)).isEmpty();
        var revoked=(TeamController.Invitation)api.invite(authA,ws,node("{\"role\":\"MEMBER\",\"expiresInHours\":1}")).getBody();
        api.revoke(authA,revoked.id());
        assertThatThrownBy(()->api.accept(authC,revoked.code(),node("{}"))).isInstanceOf(TeamController.Failure.class).satisfies(e->assertThat(((TeamController.Failure)e).code).isEqualTo("invite_expired"));
    }
    @Test void concurrentLeaderDeparturesLeaveOneLeader() throws Exception {
        var invite=(TeamController.Invitation)api.invite(authA,ws,node("{\"role\":\"MEMBER\",\"expiresInHours\":1}")).getBody();
        api.accept(authB,invite.code(),node("{}"));api.changeRole(authA,ws,b,node("{\"role\":\"LEADER\"}"));
        try(var pool=Executors.newFixedThreadPool(2)) {var gate=new CountDownLatch(1);
            var one=pool.submit(()->removeAfter(gate,authA,a));var two=pool.submit(()->removeAfter(gate,authB,b));gate.countDown();
            assertThat(List.of(one.get(10,TimeUnit.SECONDS),two.get(10,TimeUnit.SECONDS))).containsExactlyInAnyOrder("ok","last_leader");}
        assertThat(db.queryForObject("SELECT COUNT(*) FROM memberships WHERE workspace_id=? AND role='LEADER'",Integer.class,ws)).isEqualTo(1);
    }
    @Test void workspaceInputsFollowSharedProtocolRules() {
        assertThat(api.patch(authA,ws,node("{\"name\":\"\\u00a0Team\\u00a0\",\"discordUrl\":\"http://example.test/channel\"}")).name()).isEqualTo("Team");
        assertThat(api.get(authA,ws).discordUrl()).isEqualTo("http://example.test/channel");
        assertThatThrownBy(()->api.patch(authA,ws,node("{\"discordUrl\":\"https://user:pass@example.test\"}"))).isInstanceOf(TeamController.Failure.class);
        assertThatThrownBy(()->api.patch(authA,ws,node("{\"name\":\"\\u00a0\"}"))).isInstanceOf(TeamController.Failure.class);
        assertThatThrownBy(()->api.historyRequest(authA,ws,"+1")).isInstanceOf(TeamController.Failure.class);
        assertThatThrownBy(()->api.historyRequest(authA,ws,"")).isInstanceOf(TeamController.Failure.class);
        assertThat(api.historyRequest(authA,ws,"000000000000000001")).isEmpty();
    }
    private String removeAfter(CountDownLatch gate,String auth,String target) throws InterruptedException {gate.await();try{api.removeMember(auth,ws,target);return "ok";}catch(TeamController.Failure e){return e.code;}}
}
