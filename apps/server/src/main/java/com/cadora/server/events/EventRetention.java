package com.cadora.server.events;

import java.time.Clock;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** Each pass is bounded; every workspace is pruned in its own locked transaction. */
@Configuration
@EnableScheduling
public class EventRetention {
    private final JdbcTemplate db;
    private final EventStore store;
    public EventRetention(JdbcTemplate db, PlatformTransactionManager manager) {
        this.db = db;
        this.store = new EventStore(db, new TransactionTemplate(manager), Clock.systemUTC());
    }
    @Scheduled(initialDelayString = "${cadora.events.retention-initial-delay-ms:60000}",
               fixedDelayString = "${cadora.events.retention-delay-ms:3600000}")
    public void pruneExpired() {
        var ids = db.queryForList("SELECT workspace_id FROM (SELECT workspace_id FROM team_events WHERE received_at <= UTC_TIMESTAMP(6) - INTERVAL 30 DAY UNION SELECT workspace_id FROM event_deduplication WHERE received_at <= UTC_TIMESTAMP(6) - INTERVAL 90 DAY UNION SELECT workspace_id FROM alerts WHERE created_at <= UTC_TIMESTAMP(6) - INTERVAL 30 DAY) expired ORDER BY workspace_id LIMIT 100", String.class);
        for (String id : ids) {
            try { store.prune(id); }
            catch (EventStore.Rejected e) { if (!e.code.equals("not_found")) throw e; }
        }
    }
}
