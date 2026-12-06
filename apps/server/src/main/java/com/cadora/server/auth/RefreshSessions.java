package com.cadora.server.auth;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import io.github.thibaultmeyer.cuid.CUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

/** 갱신 토큰 원문은 반환 시에만 사용하고 DB에는 SHA-256 해시만 보관한다. */
public final class RefreshSessions {
    public enum Status { SUCCESS, INVALID, EXPIRED, REUSED }
    public record Issued(String userId, String token, Instant expiresAt, String familyId) {}
    public record Rotation(Status status, Issued issued) {}
    public enum Logout { SUCCESS, INVALID, FORBIDDEN }
    private record Stored(String userId, String familyId, Instant expiresAt, boolean revoked) {}
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transactions;
    private final TokenService tokens;
    private final Clock clock;

    public RefreshSessions(JdbcTemplate jdbc, TransactionTemplate transactions, TokenService tokens, Clock clock) {
        this.jdbc = jdbc;
        this.transactions = transactions;
        this.tokens = tokens;
        this.clock = clock;
    }

    public Issued create(String userId) {
        String familyId = CUID.randomCUID1().toString();
        Instant now = clock.instant();
        return transactions.execute(status -> insert(userId, familyId, now.plus(Duration.ofDays(30)), now));
    }

    /** 재사용 시 계열 폐기를 커밋해야 하므로 예외가 아니라 상태로 반환한다. */
    public Rotation rotate(String token) {
        if (token == null || token.isBlank()) return new Rotation(Status.INVALID, null);
        String hash = TokenService.hashRefreshToken(token);
        return transactions.execute(status -> {
            List<String> owners = jdbc.query("SELECT user_id FROM refresh_sessions WHERE token_hash=?", (row, rowNum) -> row.getString("user_id"), hash);
            if (owners.isEmpty()) return new Rotation(Status.INVALID, null);
            // 동일 사용자의 갱신은 사용자 행을 먼저 잠가 서로 다른 토큰 행 간 교착을 피한다.
            jdbc.queryForObject("SELECT id FROM users WHERE id=? FOR UPDATE", String.class, owners.getFirst());
            List<Stored> rows = jdbc.query("SELECT user_id,family_id,expires_at,revoked_at FROM refresh_sessions WHERE token_hash=? FOR UPDATE", RefreshSessions::stored, hash);
            if (rows.isEmpty()) return new Rotation(Status.INVALID, null);
            Stored row = rows.getFirst();
            Instant now = clock.instant();
            if (row.revoked()) {
                jdbc.update("UPDATE refresh_sessions SET revoked_at=COALESCE(revoked_at, ?) WHERE family_id=?", utc(now), row.familyId());
                return new Rotation(Status.REUSED, null);
            }
            if (!row.expiresAt().isAfter(now)) {
                jdbc.update("UPDATE refresh_sessions SET revoked_at=? WHERE token_hash=?", utc(now), hash);
                return new Rotation(Status.EXPIRED, null);
            }
            jdbc.update("UPDATE refresh_sessions SET revoked_at=? WHERE token_hash=?", utc(now), hash);
            // 같은 로그인 계열의 유효 기간을 늘리지 않는다.
            Issued issued = insert(row.userId(), row.familyId(), row.expiresAt(), now);
            return new Rotation(Status.SUCCESS, issued);
        });
    }

    public Logout logout(String token, String userId) {
        if (token == null || token.isBlank()) return Logout.INVALID;
        String hash = TokenService.hashRefreshToken(token);
        return transactions.execute(status -> {
            List<String> owners = jdbc.query("SELECT user_id FROM refresh_sessions WHERE token_hash=?", (row, n) -> row.getString(1), hash);
            if (owners.isEmpty()) return Logout.INVALID;
            jdbc.queryForObject("SELECT id FROM users WHERE id=? FOR UPDATE", String.class, owners.getFirst());
            List<Stored> rows = jdbc.query("SELECT user_id,family_id,expires_at,revoked_at FROM refresh_sessions WHERE token_hash=? FOR UPDATE", RefreshSessions::stored, hash);
            if (rows.isEmpty() || rows.getFirst().revoked() || !rows.getFirst().expiresAt().isAfter(clock.instant())) return Logout.INVALID;
            Stored row = rows.getFirst();
            if (!row.userId().equals(userId)) return Logout.FORBIDDEN;
            jdbc.update("UPDATE refresh_sessions SET revoked_at=COALESCE(revoked_at, ?) WHERE family_id=?", utc(clock.instant()), row.familyId());
            return Logout.SUCCESS;
        });
    }

    /** 계열에 폐기되지 않고 만료되지 않은 토큰이 하나라도 있으면 그 로그인 세션은 살아 있다. */
    public static boolean familyActive(JdbcTemplate jdbc, String familyId, Instant now) {
        return Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM refresh_sessions WHERE family_id=? AND revoked_at IS NULL AND expires_at>?)", Boolean.class, familyId, utc(now)));
    }

    public void revokeFamily(String familyId) {
        jdbc.update("UPDATE refresh_sessions SET revoked_at=COALESCE(revoked_at, ?) WHERE family_id=?", utc(clock.instant()), familyId);
    }

    private Issued insert(String userId, String familyId, Instant expiresAt, Instant now) {
        String token = tokens.newRefreshToken();
        jdbc.update("INSERT INTO refresh_sessions(id,user_id,token_hash,family_id,expires_at,created_at) VALUES(?,?,?,?,?,?)",
            CUID.randomCUID1().toString(), userId, TokenService.hashRefreshToken(token), familyId, utc(expiresAt), utc(now));
        return new Issued(userId, token, expiresAt, familyId);
    }

    private static Stored stored(ResultSet row, int rowNum) throws SQLException {
        return new Stored(row.getString("user_id"), row.getString("family_id"), row.getObject("expires_at", LocalDateTime.class).toInstant(ZoneOffset.UTC), row.getObject("revoked_at") != null);
    }

    private static LocalDateTime utc(Instant value) { return LocalDateTime.ofInstant(value, ZoneOffset.UTC); }
}
