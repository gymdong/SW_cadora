package com.cadora.server.auth;

import com.nimbusds.jose.jwk.source.ImmutableSecret;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;
import java.util.UUID;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.security.oauth2.core.DelegatingOAuth2TokenValidator;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.OAuth2TokenValidatorResult;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.JwsHeader;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtClaimsSet;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;
import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.security.oauth2.jwt.JwtIssuerValidator;
import org.springframework.security.oauth2.jwt.JwtTimestampValidator;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.security.oauth2.jwt.NimbusJwtEncoder;

/**
 * 액세스 토큰은 15분 유효하며 갱신 토큰 원문은 호출자에게만 반환한다.
 * 로그인으로 발급한 토큰에는 세션 계열 ID(sid)를 넣어, 로그아웃·재사용 감지로 계열이 폐기되면
 * SessionRevocationFilter가 남은 유효 기간과 상관없이 바로 거부한다.
 */
public final class TokenService {
    public record Principal(String userId, String sessionId) {}
    private static final String ISSUER = "cadora";
    private final JwtEncoder encoder;
    private final JwtDecoder decoder;
    private final Clock clock;
    private final SecureRandom random;

    public TokenService(byte[] secret, Clock clock) {
        if (secret == null || secret.length < 32) throw new IllegalArgumentException("JWT signing key must contain at least 32 bytes");
        this.clock = clock;
        this.random = new SecureRandom();
        SecretKey key = new SecretKeySpec(secret.clone(), "HmacSHA256");
        this.encoder = new NimbusJwtEncoder(new ImmutableSecret<>(key));
        NimbusJwtDecoder jwtDecoder = NimbusJwtDecoder.withSecretKey(key).macAlgorithm(MacAlgorithm.HS256).build();
        JwtTimestampValidator timestamps = new JwtTimestampValidator(Duration.ZERO);
        timestamps.setClock(clock);
        jwtDecoder.setJwtValidator(new DelegatingOAuth2TokenValidator<>(timestamps, new JwtIssuerValidator(ISSUER), jwt ->
            jwt.getExpiresAt() != null && jwt.getExpiresAt().isAfter(clock.instant()) && jwt.getIssuedAt() != null && jwt.getSubject() != null && !jwt.getSubject().isBlank()
                ? OAuth2TokenValidatorResult.success()
                : OAuth2TokenValidatorResult.failure(new OAuth2Error("invalid_token"))));
        this.decoder = jwtDecoder;
    }

    public String issueAccessToken(String userId) { return issueAccessToken(userId, null); }

    public String issueAccessToken(String userId, String sessionId) {
        if (userId == null || userId.isBlank()) throw new IllegalArgumentException("user ID is required");
        Instant now = clock.instant();
        JwtClaimsSet.Builder builder = JwtClaimsSet.builder().issuer(ISSUER).subject(userId).id(UUID.randomUUID().toString())
            .issuedAt(now).expiresAt(now.plus(Duration.ofMinutes(15)));
        if (sessionId != null && !sessionId.isBlank()) builder.claim("sid", sessionId);
        JwtClaimsSet claims = builder.build();
        return encoder.encode(JwtEncoderParameters.from(JwsHeader.with(MacAlgorithm.HS256).type("JWT").build(), claims)).getTokenValue();
    }

    public String authenticate(String token) throws JwtException {
        return verify(token).userId();
    }

    public Principal verify(String token) throws JwtException {
        Jwt jwt = decoder.decode(token);
        Object sid = jwt.getClaims().get("sid");
        return new Principal(jwt.getSubject(), sid instanceof String value && !value.isBlank() ? value : null);
    }

    public String newRefreshToken() {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    public static String hashRefreshToken(String token) {
        if (token == null || token.isBlank()) throw new IllegalArgumentException("refresh token is required");
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException("SHA-256 unavailable", impossible); }
    }
}
