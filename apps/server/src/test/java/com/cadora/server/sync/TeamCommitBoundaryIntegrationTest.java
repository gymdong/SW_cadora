package com.cadora.server.sync;

import static org.assertj.core.api.Assertions.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
@EnabledIfEnvironmentVariable(named = "CADORA_MYSQL_TEST", matches = "true")
class TeamCommitBoundaryIntegrationTest {
    @Autowired JdbcTemplate db;
    @Autowired PlatformTransactionManager manager;
    final String workspace = UUID.randomUUID().toString();
    TeamCommitBoundary boundary;
    @BeforeEach void setup() {
        db.update("INSERT INTO workspaces(id,name,type,created_at) VALUES(?,?,?,UTC_TIMESTAMP(6))", workspace,"test","CUSTOM");
        boundary = new TeamCommitBoundary(manager);
    }
    @AfterEach void cleanup() { db.update("DELETE FROM workspaces WHERE id=?", workspace); }
    TeamCommitBoundary.Result<Long> increment() {
        Long revision = db.queryForObject("SELECT state_revision FROM workspaces WHERE id=? FOR UPDATE",Long.class,workspace) + 1;
        db.update("UPDATE workspaces SET state_revision=? WHERE id=?", revision,workspace);
        return new TeamCommitBoundary.Result<>(revision,new TeamCommitBoundary.Change(revision,null,"state"));
    }
    @Test void concurrentTransactionsNotifyInCommitOrderAndRollbackDoesNotNotify() throws Exception {
        List<Long> seen = Collections.synchronizedList(new ArrayList<>());
        try (var pool = Executors.newFixedThreadPool(9); var sub = boundary.subscribe(workspace,new TeamCommitBoundary.Observer() {
            public void committed(TeamCommitBoundary.Change change) {
                try {
                    long committed = pool.submit(() -> db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,workspace)).get(10,TimeUnit.SECONDS);
                    assertThat(committed).isEqualTo(change.revision());
                } catch (Exception e) { throw new IllegalStateException(e); }
                seen.add(change.revision());
            }
            public void failed() { throw new AssertionError("observer failed"); }
        })) {
            CountDownLatch start = new CountDownLatch(1); List<Future<Long>> futures = new ArrayList<>();
            for (int i=0;i<8;i++) futures.add(pool.submit(() -> { start.await(); return boundary.commit(workspace,this::increment); }));
            start.countDown(); for (var future : futures) future.get(15,TimeUnit.SECONDS);
            assertThat(seen).containsExactly(1L,2L,3L,4L,5L,6L,7L,8L);
            assertThatThrownBy(() -> boundary.commit(workspace,() -> { increment(); throw new IllegalStateException("rollback"); })).hasMessage("rollback");
            assertThat(db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,workspace)).isEqualTo(8L);
            assertThat(seen).hasSize(8);
        }
    }
    @Test void subscriptionRegistrationCannotFallBetweenCommitAndDelivery() throws Exception {
        var entered = new CountDownLatch(1); var release = new CountDownLatch(1); var seen = new ArrayList<Long>();
        TeamCommitBoundary.Observer observer = new TeamCommitBoundary.Observer() {
            public void committed(TeamCommitBoundary.Change change) { seen.add(change.revision()); }
            public void failed() { throw new AssertionError("observer failed"); }
        };
        try (var pool = Executors.newFixedThreadPool(2)) {
            var first = pool.submit(() -> boundary.commit(workspace,() -> {
                var result = increment(); entered.countDown();
                try { if (!release.await(10,TimeUnit.SECONDS)) throw new IllegalStateException("timeout"); }
                catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new IllegalStateException(e); }
                return result;
            }));
            assertThat(entered.await(10,TimeUnit.SECONDS)).isTrue();
            var registration = pool.submit(() -> boundary.subscribe(workspace,observer));
            release.countDown(); assertThat(first.get(10,TimeUnit.SECONDS)).isEqualTo(1L);
            try (var sub = registration.get(10,TimeUnit.SECONDS)) {
                boundary.commit(workspace,this::increment);
                assertThat(seen).containsExactly(2L);
            }
            boundary.commit(workspace,this::increment); assertThat(seen).containsExactly(2L);
        }
    }
    @Test void observerFailureDoesNotTurnCommittedWriteIntoFailure() throws Exception {
        AtomicInteger failures = new AtomicInteger();
        try (var sub = boundary.subscribe(workspace,new TeamCommitBoundary.Observer() {
            public void committed(TeamCommitBoundary.Change change) { throw new IllegalStateException("delivery"); }
            public void failed() { failures.incrementAndGet(); }
        })) {
            assertThat(boundary.commit(workspace,this::increment)).isEqualTo(1L);
            assertThat(boundary.commit(workspace,this::increment)).isEqualTo(2L);
            assertThat(failures).hasValue(1);
        }
    }
}
