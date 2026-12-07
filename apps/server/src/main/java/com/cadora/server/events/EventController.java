package com.cadora.server.events;

import com.cadora.server.auth.TokenService;
import com.cadora.server.sync.TeamCommitBoundary;
import org.springframework.beans.factory.annotation.Autowired;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;

/** Authentication is deliberately isolated from the in-flight team controller. */
@RestController
@RequestMapping("/v1/workspaces")
@ConditionalOnProperty(name = "cadora.auth.signing-key")
public class EventController {
    private final TokenService tokens;
    private final EventStore store;
    private final JdbcTemplate jdbc;
    public EventController(JdbcTemplate jdbc, PlatformTransactionManager manager,
            @Value("${cadora.auth.signing-key}") String key) {
        this(jdbc, manager, key, new TeamCommitBoundary(manager));
    }
    @Autowired
    public EventController(JdbcTemplate jdbc, PlatformTransactionManager manager,
            @Value("${cadora.auth.signing-key}") String key, TeamCommitBoundary boundary) {
        this.jdbc = jdbc;
        Clock clock = Clock.systemUTC();
        this.tokens = new TokenService(key.getBytes(StandardCharsets.UTF_8), clock);
        this.store = new EventStore(jdbc, new TransactionTemplate(manager), clock, boundary);
    }
    record SequencedEvent(String seq, tools.jackson.databind.JsonNode event) {}
    @GetMapping("/{workspaceId}/events")
    ResponseEntity<?> events(@PathVariable String workspaceId,
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestParam(value = "afterSeq", required = false) String afterSeq,
            @RequestParam(value = "limit", required = false) String limit) {
        if (authorization == null || !authorization.startsWith("Bearer ") || authorization.length() <= 7)
            return error(HttpStatus.UNAUTHORIZED, "unauthenticated", null);
        final String principal;
        try { principal = tokens.authenticate(authorization.substring(7)); }
        catch (JwtException ex) { return error(HttpStatus.UNAUTHORIZED, "unauthenticated", null); }
        if (jdbc.queryForObject("SELECT COUNT(*) FROM users WHERE id=?", Integer.class, principal) == 0)
            return error(HttpStatus.UNAUTHORIZED, "unauthenticated", null);
        int pageSize = 100;
        if (limit != null) {
            if (!limit.matches("[1-9][0-9]*")) return error(HttpStatus.BAD_REQUEST, "invalid_request", null);
            try { pageSize = Integer.parseInt(limit); }
            catch (NumberFormatException ex) { return error(HttpStatus.BAD_REQUEST, "invalid_request", null); }
        }
        try {
            EventStore.Replay replay = store.replay(principal, workspaceId, afterSeq, pageSize);
            var response = ResponseEntity.ok();
            if (afterSeq == null || afterSeq.equals("0")) response.header("X-Cadora-History-Truncated", Boolean.toString(replay.historyTruncated()));
            return response.body(replay.events().stream().map(e -> new SequencedEvent(e.seq(), e.event())).toList());
        } catch (EventStore.Rejected e) {
            return switch (e.code) {
                case "cursor_expired" -> error(HttpStatus.GONE, e.code, workspaceId);
                case "forbidden" -> error(HttpStatus.FORBIDDEN, e.code, null);
                case "not_found" -> error(HttpStatus.NOT_FOUND, e.code, null);
                default -> error(HttpStatus.BAD_REQUEST, "invalid_request", null);
            };
        }
    }
    @GetMapping("/{workspaceId}/runs")
    ResponseEntity<?> runs(@PathVariable String workspaceId,
            @RequestHeader(value="Authorization",required=false) String authorization,
            @RequestParam(value="active",required=false) String active) {
        if(authorization==null || !authorization.startsWith("Bearer ") || authorization.length()<=7) return error(HttpStatus.UNAUTHORIZED,"unauthenticated",null);
        final String principal;
        try { principal=tokens.authenticate(authorization.substring(7)); }
        catch(JwtException e) { return error(HttpStatus.UNAUTHORIZED,"unauthenticated",null); }
        if(jdbc.queryForObject("SELECT COUNT(*) FROM users WHERE id=?",Integer.class,principal)==0) return error(HttpStatus.UNAUTHORIZED,"unauthenticated",null);
        if(active!=null && !active.equals("true") && !active.equals("false")) return error(HttpStatus.BAD_REQUEST,"invalid_request",null);
        try { return ResponseEntity.ok(store.runs(principal,workspaceId,"true".equals(active))); }
        catch(EventStore.Rejected e) { return error(e.code.equals("not_found")?HttpStatus.NOT_FOUND:HttpStatus.FORBIDDEN,e.code,null); }
    }
    private static ResponseEntity<?> error(HttpStatus status, String code, String workspaceId) {
        Map<String, ?> error = workspaceId == null ? Map.of("code", code, "message", code)
            : Map.of("code", code, "message", "일부 이벤트 이력이 만료되어 현재 상태를 다시 조회해야 합니다.", "details", Map.of("workspaceId", workspaceId));
        return ResponseEntity.status(status).body(Map.of("error", error));
    }
}
