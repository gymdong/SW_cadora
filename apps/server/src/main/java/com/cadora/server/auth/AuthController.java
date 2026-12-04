package com.cadora.server.auth;

import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import io.github.thibaultmeyer.cuid.CUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.core.env.Environment;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.security.oauth2.jwt.JwtException;
import tools.jackson.databind.JsonNode;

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
    private final GithubDeviceFlow github;
    private final boolean devLogin;
    /** 기기 코드 발급은 요청자별·전체 횟수를 10분 창으로 제한한다(GitHub 호출과 상태 보관을 보호). */
    private final RateLimiter deviceStarts;
    /** 비어 있지 않으면 이 GitHub 숫자 ID만 로그인·토큰 갱신을 허용한다. */
    private final Set<String> allowedGithubIds;

    public AuthController(JdbcTemplate jdbc, PlatformTransactionManager manager, Environment environment,
            @Value("${cadora.auth.signing-key}") String key,
            @Value("${cadora.auth.dev-login-enabled:false}") boolean enabled) {
        this(jdbc,manager,environment,key,enabled,new GithubDeviceFlow.HttpProvider());
    }

    @Autowired
    public AuthController(JdbcTemplate jdbc, PlatformTransactionManager manager, Environment environment,
            @Value("${cadora.auth.signing-key}") String key,
            @Value("${cadora.auth.dev-login-enabled:false}") boolean enabled,
            ObjectProvider<GithubDeviceFlow.Provider> provider) {
        this(jdbc,manager,environment,key,enabled,provider.getIfAvailable(GithubDeviceFlow.HttpProvider::new));
    }

    private AuthController(JdbcTemplate jdbc, PlatformTransactionManager manager, Environment environment,
            String key, boolean enabled, GithubDeviceFlow.Provider provider) {
        this.jdbc = jdbc;
        this.transactions = new TransactionTemplate(manager);
        Clock clock = Clock.systemUTC();
        this.tokens = new TokenService(key.getBytes(StandardCharsets.UTF_8), clock);
        this.sessions = new RefreshSessions(jdbc, transactions, tokens, clock);
        this.github = new GithubDeviceFlow(environment.getProperty("cadora.auth.github-client-id", ""), provider, clock);
        this.devLogin = DevLoginPolicy.enabled(environment,enabled);
        this.deviceStarts = new RateLimiter(environment.getProperty("cadora.auth.device-start-limit", Integer.class, 20),
            environment.getProperty("cadora.auth.device-start-total-limit", Integer.class, 120), Duration.ofMinutes(10), clock);
        this.allowedGithubIds = githubIds(environment.getProperty("cadora.auth.allowed-github-ids", ""));
    }

    record DeviceRequest(String deviceCode) {}
    @PostMapping("/auth/github/device")
    ResponseEntity<?> device(@RequestBody(required=false) JsonNode input, HttpServletRequest request) {
        if(input==null || !input.isObject() || !input.isEmpty())return error(HttpStatus.BAD_REQUEST,"invalid_request");
        if(!github.configured())return notConfigured();
        var decision=deviceStarts.acquire(client(request));
        if(!decision.allowed())return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS).header("Retry-After",String.valueOf(decision.retryAfterSeconds()))
            .body(Map.of("error",Map.of("code","rate_limited","message","rate_limited","details",Map.of("retryAfterSeconds",decision.retryAfterSeconds()))));
        try { return ResponseEntity.ok(github.start()); }
        catch (GithubDeviceFlow.NotConfigured e) { return notConfigured(); }
        catch (GithubDeviceFlow.Unavailable e) { return error(HttpStatus.SERVICE_UNAVAILABLE,"provider_unavailable"); }
    }
    private static ResponseEntity<?> notConfigured() {
        return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(Map.of("error",Map.of("code","provider_unavailable","message","provider_unavailable","details",Map.of("reason","not_configured"))));
    }

    @PostMapping("/auth/github/poll")
    ResponseEntity<?> pollRequest(@RequestBody(required=false) JsonNode input) {
        if(!stringField(input,"deviceCode"))return error(HttpStatus.BAD_REQUEST,"invalid_request");
        return poll(new DeviceRequest(input.get("deviceCode").asString()));
    }
    ResponseEntity<?> poll(DeviceRequest request) {
        if(request==null || request.deviceCode()==null || request.deviceCode().isBlank()) return error(HttpStatus.BAD_REQUEST,"invalid_request");
        try {
            var result=github.poll(request.deviceCode());
            return switch(result.status()) {
                case "pending" -> ResponseEntity.status(HttpStatus.ACCEPTED).body(Map.of("status","pending"));
                case "denied" -> error(HttpStatus.FORBIDDEN,"device_denied");
                case "expired" -> error(HttpStatus.GONE,"device_expired");
                case "slow_down" -> ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS).body(Map.of("error",Map.of("code","slow_down","message","slow_down","details",Map.of("retryAfterSeconds",result.retryAfter()))));
                case "success" -> {
                    if(!allowedGithubIds.isEmpty() && !allowedGithubIds.contains(result.identity().githubId()))yield error(HttpStatus.FORBIDDEN,"account_not_allowed");
                    yield transactions.execute(status->{
                    var identity=result.identity(); String newId=CUID.randomCUID1().toString();
                    jdbc.update("INSERT INTO users(id,github_id,display_name,avatar_url,created_at) VALUES(?,?,?,?,UTC_TIMESTAMP(6)) ON DUPLICATE KEY UPDATE display_name=VALUES(display_name),avatar_url=VALUES(avatar_url)",newId,identity.githubId(),identity.displayName(),identity.avatarUrl());
                    User user=jdbc.queryForObject("SELECT id,display_name,avatar_url FROM users WHERE github_id=?",(row,n)->new User(row.getString(1),row.getString(2),row.getString(3)),identity.githubId());
                    var session=sessions.create(user.id()); return ResponseEntity.ok(new Login(tokens.issueAccessToken(user.id(),session.familyId()),session.token(),user));
                });}
                default -> error(HttpStatus.SERVICE_UNAVAILABLE,"provider_unavailable");
            };
        } catch(GithubDeviceFlow.Unavailable e) {return error(HttpStatus.SERVICE_UNAVAILABLE,"provider_unavailable");}
    }

    @PostMapping("/auth/dev-login")
    ResponseEntity<?> devLoginRequest(@RequestBody(required = false) JsonNode input) {
        if (!devLogin) return error(HttpStatus.NOT_FOUND, "not_found");
        if(!stringField(input,"displayName"))return error(HttpStatus.BAD_REQUEST,"invalid_request");
        return devLogin(new LoginRequest(input.get("displayName").asString()));
    }
    ResponseEntity<?> devLogin(LoginRequest request) {
        if (!devLogin) return error(HttpStatus.NOT_FOUND, "not_found");
        if (request == null || request.displayName() == null || request.displayName().isBlank() || request.displayName().length() > 100)
            return error(HttpStatus.BAD_REQUEST, "invalid_request");
        return transactions.execute(status -> {
            User user = new User(CUID.randomCUID1().toString(), request.displayName().trim(), null);
            jdbc.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))", user.id(), user.displayName());
            var session = sessions.create(user.id());
            return ResponseEntity.ok(new Login(tokens.issueAccessToken(user.id(), session.familyId()), session.token(), user));
        });
    }

    @PostMapping("/auth/refresh")
    ResponseEntity<?> refreshRequest(@RequestBody(required = false) JsonNode input) {
        if(!stringField(input,"refreshToken"))return error(HttpStatus.BAD_REQUEST,"invalid_request");
        return refresh(new TokenRequest(input.get("refreshToken").asString()));
    }
    ResponseEntity<?> refresh(TokenRequest request) {
        if (request == null || request.refreshToken() == null || request.refreshToken().isBlank()) return error(HttpStatus.BAD_REQUEST, "invalid_request");
        var result = sessions.rotate(request.refreshToken());
        if (result.status() != RefreshSessions.Status.SUCCESS) return error(HttpStatus.UNAUTHORIZED, "unauthenticated");
        var issued = result.issued();
        // 허용 목록에서 빠진 계정은 다음 갱신 때 세션 계열째 끊는다.
        if (!allowed(issued.userId())) { sessions.revokeFamily(issued.familyId()); return error(HttpStatus.UNAUTHORIZED, "unauthenticated"); }
        return ResponseEntity.ok(new TokenPair(tokens.issueAccessToken(issued.userId(), issued.familyId()), issued.token()));
    }

    @PostMapping("/auth/logout")
    ResponseEntity<?> logoutRequest(@RequestHeader(value = "Authorization", required = false) String authorization, @RequestBody(required = false) JsonNode input) {
        if(authenticate(authorization)==null)return error(HttpStatus.UNAUTHORIZED,"unauthenticated");
        if(!stringField(input,"refreshToken"))return error(HttpStatus.BAD_REQUEST,"invalid_request");
        return logout(authorization,new TokenRequest(input.get("refreshToken").asString()));
    }
    ResponseEntity<?> logout(String authorization, TokenRequest request) {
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
    private boolean allowed(String userId) {
        if (allowedGithubIds.isEmpty()) return true;
        List<String> ids = jdbc.query("SELECT github_id FROM users WHERE id=?", (row, n) -> row.getString(1), userId);
        // 개발 로그인 사용자(github_id 없음)는 production에서 만들 수 없다.
        return !ids.isEmpty() && (ids.getFirst() == null || allowedGithubIds.contains(ids.getFirst()));
    }
    static Set<String> githubIds(String raw) {
        Set<String> ids = new HashSet<>();
        for (String part : raw.trim().split("[,\\s]+")) {
            if (part.isEmpty()) continue;
            if (!part.matches("[1-9][0-9]{0,19}")) throw new IllegalStateException("cadora.auth.allowed-github-ids에는 GitHub 숫자 ID를 쉼표로 구분해 적어요");
            ids.add(part);
        }
        return Set.copyOf(ids);
    }
    /** 플랫폼 프록시가 덧붙인 마지막 X-Forwarded-For 값(클라이언트가 바꿀 수 없음), 없으면 접속 주소. */
    private static String client(HttpServletRequest request) {
        String forwarded = request.getHeader("X-Forwarded-For");
        if (forwarded != null) {
            String last = forwarded.substring(forwarded.lastIndexOf(',') + 1).trim();
            if (!last.isEmpty() && last.length() <= 64) return last;
        }
        return String.valueOf(request.getRemoteAddr());
    }
    private static boolean stringField(JsonNode input,String field) {
        return input!=null && input.isObject() && input.size()==1 && input.has(field) && input.get(field).isString();
    }
    private static ResponseEntity<?> error(HttpStatus status, String code) {
        return ResponseEntity.status(status).body(Map.of("error", Map.of("code", code, "message", code)));
    }
}
