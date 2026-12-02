package com.cadora.server.auth;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.security.oauth2.jwt.JwtException;

@RestController
@RequestMapping("/v1")
@ConditionalOnProperty(name = "cadora.auth.signing-key")
public class AuthController {
    record User(String id, String displayName, String avatarUrl) {}
    record Login(String accessToken, String refreshToken, User user) {}
    record TokenPair(String accessToken, String refreshToken) {}
    record LoginRequest(String displayName) {}
    record TokenRequest(String refreshToken) {}
    record Workspace(String id, String name, String role) {}
    record Me(String id, String displayName, String avatarUrl, List<Workspace> workspaces) {}
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transactions;
    private final TokenService tokens;
    private final RefreshSessions sessions;
    private final boolean devLogin;

    public AuthController(JdbcTemplate jdbc, PlatformTransactionManager manager, Environment environment,
            @Value("${cadora.auth.signing-key}") String key,
            @Value("${cadora.auth.dev-login-enabled:false}") boolean enabled) {
        this.jdbc = jdbc;
        this.transactions = new TransactionTemplate(manager);
        Clock clock = Clock.systemUTC();
        this.tokens = new TokenService(key.getBytes(StandardCharsets.UTF_8), clock);
        this.sessions = new RefreshSessions(jdbc, transactions, tokens, clock);
        this.devLogin = enabled && !"production".equalsIgnoreCase(environment.getProperty("NODE_ENV", ""))
            && !environment.acceptsProfiles(Profiles.of("production"));
    }

    @PostMapping("/auth/dev-login")
    ResponseEntity<?> devLogin(@RequestBody(required = false) LoginRequest request) {
        if (!devLogin) return error(HttpStatus.NOT_FOUND, "not_found");
        if (request == null || request.displayName() == null || request.displayName().isBlank() || request.displayName().length() > 100)
            return error(HttpStatus.BAD_REQUEST, "invalid_request");
        return transactions.execute(status -> {
            User user = new User(UUID.randomUUID().toString(), request.displayName().trim(), null);
            jdbc.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))", user.id(), user.displayName());
            var session = sessions.create(user.id());
            return ResponseEntity.ok(new Login(tokens.issueAccessToken(user.id()), session.token(), user));
        });
    }

    @PostMapping("/auth/refresh")
    ResponseEntity<?> refresh(@RequestBody(required = false) TokenRequest request) {
        if (request == null || request.refreshToken() == null || request.refreshToken().isBlank()) return error(HttpStatus.BAD_REQUEST, "invalid_request");
        var result = sessions.rotate(request.refreshToken());
        if (result.status() != RefreshSessions.Status.SUCCESS) return error(HttpStatus.UNAUTHORIZED, "unauthenticated");
        return ResponseEntity.ok(new TokenPair(tokens.issueAccessToken(result.issued().userId()), result.issued().token()));
    }

    @PostMapping("/auth/logout")
    ResponseEntity<?> logout(@RequestHeader(value = "Authorization", required = false) String authorization, @RequestBody(required = false) TokenRequest request) {
        String userId = authenticate(authorization);
        if (userId == null) return error(HttpStatus.UNAUTHORIZED, "unauthenticated");
        if (request == null || request.refreshToken() == null || request.refreshToken().isBlank()) return error(HttpStatus.BAD_REQUEST, "invalid_request");
        return switch (sessions.logout(request.refreshToken(), userId)) {
            case SUCCESS -> ResponseEntity.noContent().build();
            case FORBIDDEN -> error(HttpStatus.FORBIDDEN, "forbidden");
            case INVALID -> error(HttpStatus.UNAUTHORIZED, "unauthenticated");
        };
    }

    @GetMapping("/me")
    ResponseEntity<?> me(@RequestHeader(value = "Authorization", required = false) String authorization) {
        String userId = authenticate(authorization);
        if (userId == null) return error(HttpStatus.UNAUTHORIZED, "unauthenticated");
        List<User> users = jdbc.query("SELECT id,display_name,avatar_url FROM users WHERE id=?", (row, n) -> new User(row.getString(1), row.getString(2), row.getString(3)), userId);
        if (users.isEmpty()) return error(HttpStatus.UNAUTHORIZED, "unauthenticated");
        User user = users.getFirst();
        List<Workspace> workspaces = jdbc.query("SELECT w.id,w.name,m.role FROM memberships m JOIN workspaces w ON w.id=m.workspace_id WHERE m.user_id=? ORDER BY w.id", (row, n) -> new Workspace(row.getString(1), row.getString(2), row.getString(3)), userId);
        return ResponseEntity.ok(new Me(user.id(), user.displayName(), user.avatarUrl(), workspaces));
    }

    private String authenticate(String authorization) {
        if (authorization == null || !authorization.startsWith("Bearer ") || authorization.length() <= 7) return null;
        try { return tokens.authenticate(authorization.substring(7)); } catch (JwtException ex) { return null; }
    }
    private static ResponseEntity<?> error(HttpStatus status, String code) {
        return ResponseEntity.status(status).body(Map.of("error", Map.of("code", code, "message", code)));
    }
}
