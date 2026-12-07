package com.cadora.server.events;

import com.cadora.server.auth.TokenService;
import com.cadora.server.sync.TeamCommitBoundary;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/v1")
@ConditionalOnProperty(name="cadora.sync.experimental-alerts",havingValue="true")
public class AlertController {
    private final JdbcTemplate db; private final TokenService tokens; private final AlertStore alerts;
    public AlertController(JdbcTemplate db,PlatformTransactionManager manager,TeamCommitBoundary boundary,@Value("${cadora.auth.signing-key}") String key) {
        this.db=db; tokens=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC()); alerts=new AlertStore(db,manager,boundary,Clock.systemUTC());
    }
    private String principal(String header) {
        if(header==null || !header.startsWith("Bearer ") || header.length()<=7) throw new EventStore.Rejected("unauthenticated");
        try { String id=tokens.authenticate(header.substring(7)); if(db.queryForObject("SELECT COUNT(*) FROM users WHERE id=?",Integer.class,id)==0) throw new EventStore.Rejected("unauthenticated"); return id; }
        catch(JwtException e) { throw new EventStore.Rejected("unauthenticated"); }
    }
    @ExceptionHandler(EventStore.Rejected.class) ResponseEntity<?> rejected(EventStore.Rejected e) {
        HttpStatus status=switch(e.code) { case "unauthenticated" -> HttpStatus.UNAUTHORIZED; case "forbidden" -> HttpStatus.FORBIDDEN; case "not_found" -> HttpStatus.NOT_FOUND; case "alert_state_conflict" -> HttpStatus.CONFLICT; default -> HttpStatus.BAD_REQUEST; };
        return ResponseEntity.status(status).body(Map.of("error",Map.of("code",e.code,"message",e.code)));
    }
    @GetMapping("/workspaces/{workspace}/alerts") List<JsonNode> list(@PathVariable String workspace,@RequestHeader(value="Authorization",required=false) String auth,@RequestParam(value="status",required=false) String status) {
        String user=principal(auth); Set<String> statuses=new HashSet<>();
        if(status!=null) { if(status.isEmpty()) throw new EventStore.Rejected("invalid_request"); statuses.addAll(List.of(status.split(",",-1))); }
        return alerts.list(user,workspace,statuses);
    }
    @GetMapping("/alerts/{id}/evidence") List<JsonNode> evidence(@PathVariable String id,@RequestHeader(value="Authorization",required=false) String auth) { return alerts.evidence(principal(auth),id); }
    @PostMapping("/alerts/{id}/actions") JsonNode action(@PathVariable String id,@RequestHeader(value="Authorization",required=false) String auth,@RequestBody JsonNode body) {
        String user=principal(auth); if(body==null || !body.isObject() || !body.propertyNames().equals(Set.of("action")) || !body.get("action").isString()) throw new EventStore.Rejected("invalid_request");
        return alerts.action(user,id,body.get("action").asString());
    }
    @PostMapping("/alerts/{id}/feedback") ResponseEntity<?> feedback(@PathVariable String id,@RequestHeader(value="Authorization",required=false) String auth,@RequestBody JsonNode body) {
        String user=principal(auth); if(body==null || !body.isObject() || !body.has("useful") || !body.get("useful").isBoolean() || !Set.of("useful","note").containsAll(body.propertyNames()) || (body.has("note") && !body.get("note").isString())) throw new EventStore.Rejected("invalid_request");
        alerts.feedback(user,id,body.get("useful").asBoolean(),body.has("note")?body.get("note").asString():null); return ResponseEntity.noContent().build();
    }
}
