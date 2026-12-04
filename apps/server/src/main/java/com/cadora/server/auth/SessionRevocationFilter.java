package com.cadora.server.auth;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * 로그아웃·재사용 감지로 폐기된 로그인 세션의 액세스 토큰을 남은 15분과 상관없이 거부한다.
 * 모든 API에 공통으로 적용되며, 서명이 틀린 토큰은 각 API의 인증 검사(401)에 맡긴다.
 */
@Component
@ConditionalOnProperty(name = "cadora.auth.signing-key")
public class SessionRevocationFilter extends OncePerRequestFilter {
    private final JdbcTemplate jdbc;
    private final Clock clock = Clock.systemUTC();
    private final TokenService tokens;

    public SessionRevocationFilter(JdbcTemplate jdbc, @Value("${cadora.auth.signing-key}") String key) {
        this.jdbc = jdbc;
        this.tokens = new TokenService(key.getBytes(StandardCharsets.UTF_8), clock);
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain) throws ServletException, IOException {
        String header = request.getHeader("Authorization");
        if (header != null && header.startsWith("Bearer ") && header.length() > 7) {
            TokenService.Principal principal = null;
            try { principal = tokens.verify(header.substring(7)); } catch (JwtException ignored) { /* 각 API가 401로 처리한다 */ }
            if (principal != null && principal.sessionId() != null && !RefreshSessions.familyActive(jdbc, principal.sessionId(), clock.instant())) {
                response.setStatus(401); response.setContentType("application/json"); response.setCharacterEncoding("UTF-8");
                response.getWriter().write("{\"error\":{\"code\":\"unauthenticated\",\"message\":\"unauthenticated\"}}");
                return;
            }
        }
        chain.doFilter(request, response);
    }
}
