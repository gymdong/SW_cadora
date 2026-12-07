package com.cadora.server.events;

import static org.assertj.core.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import com.cadora.server.auth.TokenService;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.UUID;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
@EnabledIfEnvironmentVariable(named = "CADORA_MYSQL_TEST", matches = "true")
class EventHttpIntegrationTest {
    @Autowired JdbcTemplate db;
    @Autowired PlatformTransactionManager tm;
    final String user = UUID.randomUUID().toString(), viewer = UUID.randomUUID().toString(), outsider = UUID.randomUUID().toString(), ws = UUID.randomUUID().toString();
    final String key = "test-signing-key-for-events-at-least-32-bytes";
    MockMvc mvc;
    TokenService tokens;
    String bearer(String id) { return "Bearer " + tokens.issueAccessToken(id); }
    @BeforeEach void setup() {
        for (String id : new String[]{user,viewer,outsider}) db.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))",id,"test");
        db.update("INSERT INTO workspaces(id,name,type,created_at) VALUES(?,?,?,UTC_TIMESTAMP(6))",ws,"test","CUSTOM");
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'MEMBER',UTC_TIMESTAMP(6))",ws,user);
        db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'VIEWER',UTC_TIMESTAMP(6))",ws,viewer);
        tokens = new TokenService(key.getBytes(StandardCharsets.UTF_8), Clock.systemUTC());
        mvc = MockMvcBuilders.standaloneSetup(new EventController(db,tm,key)).build();
    }
    @AfterEach void cleanup() { db.update("DELETE FROM workspaces WHERE id=?",ws); db.update("DELETE FROM users WHERE id IN (?,?,?)",user,viewer,outsider); }
    void publish(Instant received) {
        var store = new EventStore(db,new TransactionTemplate(tm),Clock.fixed(received,ZoneOffset.UTC));
        var e = new JsonMapper().readTree("""
            {"id":"%s","v":1,"workspaceId":"%s","userId":"%s","at":"2026-11-25T00:00:00Z","type":"agent_activity","agentRunId":"11111111-1111-4111-8111-111111111111","activity":"turn_end"}
            """.formatted(UUID.randomUUID(),ws,user));
        store.publish(user,e);
    }
    @Test void authenticatedReplayAndInputBoundaries() throws Exception {
        publish(Instant.now());
        String path = "/v1/workspaces/" + ws + "/events";
        mvc.perform(get(path)).andExpect(status().isUnauthorized());
        mvc.perform(get(path).header("Authorization","Bearer invalid")).andExpect(status().isUnauthorized());
        mvc.perform(get(path).header("Authorization",bearer(viewer))).andExpect(status().isForbidden());
        mvc.perform(get(path).header("Authorization",bearer(outsider))).andExpect(status().isForbidden());
        mvc.perform(get(path).header("Authorization",bearer(user)).param("limit","" )).andExpect(status().isBadRequest());
        mvc.perform(get(path).header("Authorization",bearer(user)).param("afterSeq","01")).andExpect(status().isBadRequest());
        mvc.perform(get(path).header("Authorization",bearer(user))).andExpect(status().isOk()).andExpect(header().string("X-Cadora-History-Truncated","false"))
            .andExpect(jsonPath("$[0].seq").value("1")).andExpect(jsonPath("$[0].stateRevision").doesNotExist());
        mvc.perform(get(path).header("Authorization",bearer(user)).param("afterSeq","1")).andExpect(status().isOk()).andExpect(content().json("[]"));
    }
    @Test void expiryIsCommittedOnExpiredCursorAndPeriodicCleanup() throws Exception {
        publish(Instant.now().minus(Duration.ofDays(31)));
        publish(Instant.now().minus(Duration.ofDays(31)));
        String path = "/v1/workspaces/" + ws + "/events";
        mvc.perform(get(path).header("Authorization",bearer(user)).param("afterSeq","1")).andExpect(status().isGone()).andExpect(jsonPath("$.error.code").value("cursor_expired"));
        assertThat(db.queryForObject("SELECT deleted_event_seq FROM workspaces WHERE id=?",Long.class,ws)).isEqualTo(2);
        assertThat(db.queryForObject("SELECT COUNT(*) FROM team_events WHERE workspace_id=?",Integer.class,ws)).isZero();
        mvc.perform(get(path).header("Authorization",bearer(user))).andExpect(status().isOk()).andExpect(header().string("X-Cadora-History-Truncated","true"));
        db.update("UPDATE event_deduplication SET received_at=UTC_TIMESTAMP(6)-INTERVAL 91 DAY WHERE workspace_id=?",ws);
        new EventRetention(db,tm).pruneExpired();
        assertThat(db.queryForObject("SELECT COUNT(*) FROM event_deduplication WHERE workspace_id=?",Integer.class,ws)).isZero();
    }
}
