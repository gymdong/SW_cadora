package com.cadora.server.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;
import org.springframework.security.oauth2.jwt.JwtException;

class TokenServiceTest {
    private static final byte[] SECRET = "test-only-signing-key-at-least-32-bytes".getBytes(java.nio.charset.StandardCharsets.UTF_8);
    private static final Instant NOW = Instant.parse("2026-11-25T00:00:00Z");
    private static TokenService serviceAt(Instant time) { return new TokenService(SECRET, Clock.fixed(time, ZoneOffset.UTC)); }

    @Test
    void accessTokenHasBoundedLifetimeAndRejectsTampering() {
        String token = serviceAt(NOW).issueAccessToken("user-1");
        assertThat(serviceAt(NOW.plusSeconds(899)).authenticate(token)).isEqualTo("user-1");
        assertThatThrownBy(() -> serviceAt(NOW.plusSeconds(900)).authenticate(token)).isInstanceOf(JwtException.class);
        assertThatThrownBy(() -> serviceAt(NOW.plusSeconds(901)).authenticate(token)).isInstanceOf(JwtException.class);
        String forged = token.substring(0, token.lastIndexOf('.') + 1) + "invalid-signature";
        assertThatThrownBy(() -> serviceAt(NOW).authenticate(forged)).isInstanceOf(JwtException.class);
    }

    @Test
    void sessionIdTravelsInsideTheAccessToken() {
        TokenService service = serviceAt(NOW);
        assertThat(service.verify(service.issueAccessToken("user-1", "family-1"))).isEqualTo(new TokenService.Principal("user-1", "family-1"));
        assertThat(service.verify(service.issueAccessToken("user-1")).sessionId()).isNull();
        assertThat(service.authenticate(service.issueAccessToken("user-1", "family-1"))).isEqualTo("user-1");
    }

    @Test
    void refreshTokensAreRandomAndStoredOnlyAsHashes() {
        TokenService service = serviceAt(NOW);
        String one = service.newRefreshToken(), two = service.newRefreshToken();
        assertThat(one).isNotEqualTo(two).hasSize(43);
        assertThat(TokenService.hashRefreshToken(one)).hasSize(64).doesNotContain(one);
        assertThat(TokenService.hashRefreshToken(one)).isEqualTo(TokenService.hashRefreshToken(one));
        assertThat(TokenService.hashRefreshToken(one)).isNotEqualTo(TokenService.hashRefreshToken(two));
        assertThatThrownBy(() -> new TokenService(new byte[8], Clock.systemUTC())).isInstanceOf(IllegalArgumentException.class);
    }
}
