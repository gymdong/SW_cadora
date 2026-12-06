package com.cadora.server.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
@EnabledIfEnvironmentVariable(named = "CADORA_MYSQL_TEST", matches = "true")
class RefreshSessionsIntegrationTest {
    @Autowired JdbcTemplate jdbc;
    @Autowired PlatformTransactionManager transactionManager;
    private final String userId = UUID.randomUUID().toString();
    private static final Instant NOW = Instant.parse("2026-11-25T00:00:00Z");
    private static final byte[] KEY = "test-only-signing-key-at-least-32-bytes".getBytes(StandardCharsets.UTF_8);

    private RefreshSessions service(Instant time) {
        Clock clock = Clock.fixed(time, ZoneOffset.UTC);
        return new RefreshSessions(jdbc, new TransactionTemplate(transactionManager), new TokenService(KEY, clock), clock);
    }
    @BeforeEach void insertUser() { jdbc.update("INSERT INTO users(id,display_name,created_at) VALUES(?,?,UTC_TIMESTAMP(6))", userId, "test"); }
    @AfterEach void deleteUser() { jdbc.update("DELETE FROM refresh_sessions WHERE user_id=?", userId); jdbc.update("DELETE FROM users WHERE id=?", userId); }

    @Test
    void familyStaysActiveAcrossRotationUntilLogout() {
        RefreshSessions service = service(NOW);
        RefreshSessions.Issued issued = service.create(userId);
        assertThat(RefreshSessions.familyActive(jdbc, issued.familyId(), NOW)).isTrue();
        RefreshSessions.Issued rotated = service.rotate(issued.token()).issued();
        assertThat(rotated.familyId()).isEqualTo(issued.familyId());
        assertThat(RefreshSessions.familyActive(jdbc, issued.familyId(), NOW)).isTrue();
        assertThat(service.logout(rotated.token(), userId)).isEqualTo(RefreshSessions.Logout.SUCCESS);
        assertThat(RefreshSessions.familyActive(jdbc, issued.familyId(), NOW)).isFalse();
        RefreshSessions.Issued other = service.create(userId);
        service.revokeFamily(other.familyId());
        assertThat(RefreshSessions.familyActive(jdbc, other.familyId(), NOW)).isFalse();
    }

    @Test
    void rotationHashesTokensAndReuseRevokesTheWholeFamily() {
        RefreshSessions service = service(NOW);
        RefreshSessions.Issued initial = service.create(userId);
        assertThat(initial.expiresAt()).isEqualTo(NOW.plusSeconds(30L * 24 * 3600));
        String stored = jdbc.queryForObject("SELECT token_hash FROM refresh_sessions WHERE user_id=?", String.class, userId);
        assertThat(stored).isEqualTo(TokenService.hashRefreshToken(initial.token())).isNotEqualTo(initial.token());
        assertThat(jdbc.queryForObject("SELECT id FROM refresh_sessions WHERE user_id=?",String.class,userId)).matches("c[a-z0-9]{24}");
        assertThat(jdbc.queryForObject("SELECT family_id FROM refresh_sessions WHERE user_id=?",String.class,userId)).matches("c[a-z0-9]{24}");
        RefreshSessions.Rotation rotation = service.rotate(initial.token());
        assertThat(rotation.status()).isEqualTo(RefreshSessions.Status.SUCCESS);
        assertThat(rotation.issued().expiresAt()).isEqualTo(initial.expiresAt());
        assertThat(service.rotate(initial.token()).status()).isEqualTo(RefreshSessions.Status.REUSED);
        assertThat(service.rotate(rotation.issued().token()).status()).isEqualTo(RefreshSessions.Status.REUSED);
    }

    @Test
    void legacyUuidSessionsContinueToRotate() {
        RefreshSessions service=service(NOW);
        String token=service.create(userId).token();
        String family=UUID.randomUUID().toString();
        dbLegacySession(token,family);
        var result=service.rotate(token);
        assertThat(result.status()).isEqualTo(RefreshSessions.Status.SUCCESS);
        assertThat(jdbc.queryForObject("SELECT family_id FROM refresh_sessions WHERE token_hash=?",String.class,TokenService.hashRefreshToken(result.issued().token()))).isEqualTo(family);
    }
    private void dbLegacySession(String token,String family) {
        jdbc.update("UPDATE refresh_sessions SET id=?,family_id=? WHERE token_hash=?",UUID.randomUUID().toString(),family,TokenService.hashRefreshToken(token));
    }

    @Test
    void logoutRejectsAnotherUserAndRevokesOnlyTheSelectedFamily() {
        RefreshSessions service = service(NOW);
        String first = service.create(userId).token();
        String second = service.create(userId).token();
        assertThat(service.logout(first, "another-user")).isEqualTo(RefreshSessions.Logout.FORBIDDEN);
        assertThat(service.logout(first, userId)).isEqualTo(RefreshSessions.Logout.SUCCESS);
        assertThat(service.logout(first, userId)).isEqualTo(RefreshSessions.Logout.INVALID);
        assertThat(service.rotate(first).status()).isEqualTo(RefreshSessions.Status.REUSED);
        assertThat(service.rotate(second).status()).isEqualTo(RefreshSessions.Status.SUCCESS);
    }

    @Test
    void expiredTokensCannotRotate() {
        RefreshSessions.Issued initial = service(NOW).create(userId);
        assertThat(service(initial.expiresAt()).rotate(initial.token()).status()).isEqualTo(RefreshSessions.Status.EXPIRED);
        assertThat(service(NOW).rotate("not-a-token").status()).isEqualTo(RefreshSessions.Status.INVALID);
    }

    @Test
    void concurrentReuseRevokesTheNewlyIssuedToken() throws Exception {
        RefreshSessions service = service(NOW);
        String original = service.create(userId).token();
        CountDownLatch start = new CountDownLatch(1);
        try (var pool = Executors.newFixedThreadPool(2)) {
            var one = pool.submit(() -> { start.await(); return service.rotate(original); });
            var two = pool.submit(() -> { start.await(); return service.rotate(original); });
            start.countDown();
            var first = one.get(10, TimeUnit.SECONDS);
            var second = two.get(10, TimeUnit.SECONDS);
            assertThat(java.util.List.of(first.status(), second.status())).containsExactlyInAnyOrder(RefreshSessions.Status.SUCCESS, RefreshSessions.Status.REUSED);
            String replacement = first.issued() != null ? first.issued().token() : second.issued().token();
            assertThat(service.rotate(replacement).status()).isEqualTo(RefreshSessions.Status.REUSED);
        }
    }

    @Test
    void oldTokenReuseAndCurrentTokenRotationAreSerialized() throws Exception {
        RefreshSessions service = service(NOW);
        String original = service.create(userId).token();
        String current = service.rotate(original).issued().token();
        CountDownLatch start = new CountDownLatch(1);
        try (var pool = Executors.newFixedThreadPool(2)) {
            var reuse = pool.submit(() -> { start.await(); return service.rotate(original); });
            var rotate = pool.submit(() -> { start.await(); return service.rotate(current); });
            start.countDown();
            assertThat(reuse.get(10, TimeUnit.SECONDS).status()).isEqualTo(RefreshSessions.Status.REUSED);
            RefreshSessions.Rotation result = rotate.get(10, TimeUnit.SECONDS);
            assertThat(result.status()).isIn(RefreshSessions.Status.SUCCESS, RefreshSessions.Status.REUSED);
            if (result.issued() != null) assertThat(service.rotate(result.issued().token()).status()).isEqualTo(RefreshSessions.Status.REUSED);
        }
    }
}
