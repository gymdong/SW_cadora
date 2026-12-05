package com.cadora.server;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 더는 쓰이지 않는 행을 주기적으로 지워 표가 끝없이 커지지 않게 한다.
 * - 갱신 토큰: 계열 만료 후 하루가 지난 행(재사용 감지는 계열 만료 전까지만 필요하다).
 * - 초대: 수락되지 않은 채 만료·회수된 지 30일이 지난 행(수락된 초대는 멱등 재수락에 필요해 남긴다).
 */
@Component
public class Maintenance {
    private static final Logger log = LoggerFactory.getLogger(Maintenance.class);
    private static final int BATCH = 5000;
    private final JdbcTemplate jdbc;

    public Maintenance(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    @Scheduled(initialDelayString = "PT10M", fixedDelayString = "PT6H")
    public void purge() {
        int sessions = repeat("DELETE FROM refresh_sessions WHERE expires_at < UTC_TIMESTAMP(6) - INTERVAL 1 DAY LIMIT " + BATCH);
        int invites = repeat("DELETE FROM invites WHERE accepted_by IS NULL AND (expires_at < UTC_TIMESTAMP(6) - INTERVAL 30 DAY OR revoked_at < UTC_TIMESTAMP(6) - INTERVAL 30 DAY) LIMIT " + BATCH);
        if (sessions + invites > 0) log.info("오래된 행 정리: refresh_sessions {}건, invites {}건", sessions, invites);
    }

    private int repeat(String sql) {
        int total = 0;
        for (int i = 0; i < 100; i++) {
            int deleted = jdbc.update(sql);
            total += deleted;
            if (deleted < BATCH) break;
        }
        return total;
    }
}
