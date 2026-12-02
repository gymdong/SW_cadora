package com.cadora.server.events;

import static org.assertj.core.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.cadora.server.auth.AuthController;
import com.cadora.server.auth.TokenService;
import java.nio.charset.StandardCharsets;
import com.cadora.server.team.TeamController;
import java.time.Clock;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
@EnabledIfEnvironmentVariable(named = "CADORA_MYSQL_TEST", matches = "true")
class TeamEventApiIntegrationTest {
    @Autowired JdbcTemplate db;
    @Autowired PlatformTransactionManager manager;
    static final String KEY = "test-only-signing-key-at-least-32-bytes";
    final JsonMapper json = new JsonMapper();
    final List<String> users = new ArrayList<>();
    MockMvc mvc;
    String ws;
    record Login(String id, String token) { String auth() { return "Bearer " + token; } }
    @BeforeEach void setup() {
        mvc = MockMvcBuilders.standaloneSetup(new AuthController(db,manager,new MockEnvironment(),KEY,true),
            new TeamController(db,manager,KEY),new EventController(db,manager,KEY)).build();
    }
    @AfterEach void cleanup() {
        if (ws != null) db.update("DELETE FROM workspaces WHERE id=?",ws);
        for (String id : users) { db.update("DELETE FROM refresh_sessions WHERE user_id=?",id); db.update("DELETE FROM users WHERE id=?",id); }
    }
    JsonNode postJson(String path, String auth, String body, int status) throws Exception {
        var req = post(path).contentType("application/json").content(body);
        if (auth != null) req.header("Authorization",auth);
        var res = mvc.perform(req).andExpect(status().is(status)).andReturn().getResponse();
        return json.readTree(res.getContentAsString());
    }
    Login login(String name) throws Exception {
        JsonNode data = postJson("/v1/auth/dev-login",null,"{\"displayName\":\"" + name + "\"}",200);
        String id = data.get("user").get("id").asString(); users.add(id);
        return new Login(id,data.get("accessToken").asString());
    }
    @Test void realTokensInvitesRoleChangesAndPrivacyControlEventAccess() throws Exception {
        Login leader = login("leader"), member = login("member"), viewer = login("viewer");
        ws = postJson("/v1/workspaces",leader.auth(),"{\"name\":\"Team\",\"type\":\"DEV_TEAM\"}",201).get("id").asString();
        for (var pair : List.of(new Object[]{member,"MEMBER"},new Object[]{viewer,"VIEWER"})) {
            Login target = (Login) pair[0];
            String code = postJson("/v1/workspaces/"+ws+"/invites",leader.auth(),"{\"role\":\""+pair[1]+"\",\"expiresInHours\":1}",201).get("code").asString();
            postJson("/v1/invites/"+code+"/accept",target.auth(),"{}",200);
        }
        mvc.perform(patch("/v1/workspaces/"+ws+"/members/me/privacy").header("Authorization",member.auth()).contentType("application/json").content("{\"shareTaskTitle\":false}")).andExpect(status().isOk());
        var store = new EventStore(db,new TransactionTemplate(manager),Clock.systemUTC());
        JsonNode event = json.readTree("""
            {"id":"%s","v":1,"workspaceId":"%s","userId":"%s","at":"2026-11-25T00:00:00Z","type":"agent_run","agentRunId":"11111111-1111-4111-8111-111111111111","tool":"codex","taskTitle":"private title","branch":"main","status":"running","observe":"process"}
            """.formatted(UUID.randomUUID(),ws,member.id()));
        store.publish(member.id(),event);
        String path = "/v1/workspaces/"+ws+"/events";
        mvc.perform(get(path).header("Authorization",leader.auth())).andExpect(status().isOk()).andExpect(jsonPath("$[0].event.taskTitle").doesNotExist());
        mvc.perform(get(path).header("Authorization",member.auth())).andExpect(status().isOk());
        mvc.perform(get(path).header("Authorization",viewer.auth())).andExpect(status().isForbidden());
        assertThatThrownBy(() -> store.publish(viewer.id(),event.deepCopy())).hasMessage("forbidden");
        mvc.perform(patch("/v1/workspaces/"+ws+"/members/"+member.id()).header("Authorization",leader.auth()).contentType("application/json").content("{\"role\":\"VIEWER\"}")).andExpect(status().isOk());
        mvc.perform(get(path).header("Authorization",member.auth())).andExpect(status().isForbidden());
        assertThatThrownBy(() -> store.publish(member.id(),event)).hasMessage("forbidden");
        mvc.perform(delete("/v1/workspaces/"+ws+"/members/"+viewer.id()).header("Authorization",leader.auth())).andExpect(status().isNoContent());
        mvc.perform(get(path).header("Authorization",viewer.auth())).andExpect(status().isForbidden());
        String missingToken = new TokenService(KEY.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()).issueAccessToken(UUID.randomUUID().toString());
        mvc.perform(get(path).header("Authorization","Bearer " + missingToken)).andExpect(status().isUnauthorized());
    }
}
