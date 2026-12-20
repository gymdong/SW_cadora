package com.cadora.server.sync;

import static org.assertj.core.api.Assertions.*;
import java.time.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.Test;

class SnapshotBufferTest {
    static final Instant NOW = Instant.parse("2026-11-25T00:00:00Z");
    static class MutableClock extends Clock {
        Instant now = NOW;
        public ZoneId getZone() { return ZoneOffset.UTC; }
        public Clock withZone(ZoneId zone) { return this; }
        public Instant instant() { return now; }
    }
    SnapshotBuffer make(Clock clock) { return new SnapshotBuffer("connection", "user", "workspace", clock); }
    SnapshotBuffer.Change event(long seq, long revision) { return new SnapshotBuffer.Change(revision, seq, "event" + seq); }
    SnapshotBuffer.Change state(long revision) { return new SnapshotBuffer.Change(revision, null, "state" + revision); }
    @Test void oneUseTokenIsBoundToConnectionUserAndTeam() {
        var b = make(Clock.fixed(NOW, ZoneOffset.UTC));
        var token = b.token();
        assertThat(b.beginRead("other", "user", "workspace", token)).isFalse();
        assertThat(b.beginRead("connection", "other", "workspace", token)).isFalse();
        assertThat(b.beginRead("connection", "user", "other", token)).isFalse();
        assertThat(b.beginRead("connection", "user", "workspace", "wrong")).isFalse();
        assertThat(b.beginRead("connection", "user", "workspace", token)).isTrue();
        assertThat(b.beginRead("connection", "user", "workspace", token)).isFalse();
        assertThat(b.finishRead(10, 12)).isTrue();
        assertThat(b.apply("connection", "user", "workspace", token, 11, 12)).isFalse();
        assertThat(b.apply("other", "user", "workspace", token, 10, 12)).isFalse();
        assertThat(b.apply("connection", "user", "workspace", token, 10, 12)).isTrue();
        assertThat(b.apply("connection", "user", "workspace", token, 10, 12)).isFalse();
        assertThat(make(Clock.fixed(NOW, ZoneOffset.UTC)).token()).isNotEqualTo(token);
    }
    @Test void bufferedChangesAreFilteredAndDrainedInOrderIncludingNewArrivals() {
        var b = make(Clock.fixed(NOW, ZoneOffset.UTC));
        assertThat(b.append(event(5, 6))).isEqualTo(SnapshotBuffer.Append.BUFFERED);
        assertThat(b.append(state(7))).isEqualTo(SnapshotBuffer.Append.BUFFERED);
        assertThat(b.beginRead("connection", "user", "workspace", b.token())).isTrue();
        assertThat(b.finishRead(5, 7)).isTrue();
        b.append(event(6, 8)); b.append(state(9));
        assertThat(b.apply("connection", "user", "workspace", b.token(), 5, 7)).isTrue();
        assertThat(b.next().change()).isEqualTo(event(6, 8));
        b.append(event(7, 10));
        assertThat(b.next().change()).isEqualTo(state(9));
        assertThat(b.next().change()).isEqualTo(event(7, 10));
        assertThat(b.next().ready()).isTrue();
        assertThat(b.append(event(8, 11))).isEqualTo(SnapshotBuffer.Append.LIVE);
    }
    @Test void expirationOverflowAndDisconnectInvalidateState() {
        var clock = new MutableClock(); var expired = make(clock);
        assertThat(expired.beginRead("connection", "user", "workspace", expired.token())).isTrue();
        assertThat(expired.finishRead(0, 0)).isTrue();
        clock.now = NOW.plusSeconds(60);
        assertThat(expired.apply("connection", "user", "workspace", expired.token(), 0, 0)).isFalse();
        assertThat(expired.append(state(1))).isEqualTo(SnapshotBuffer.Append.INVALID);
        var full = make(Clock.fixed(NOW, ZoneOffset.UTC));
        for (int i = 0; i < 500; i++) assertThat(full.append(state(i))).isEqualTo(SnapshotBuffer.Append.BUFFERED);
        assertThat(full.append(state(500))).isEqualTo(SnapshotBuffer.Append.OVERFLOW);
        assertThat(full.beginRead("connection", "user", "workspace", full.token())).isFalse();
        var closed = make(Clock.fixed(NOW, ZoneOffset.UTC)); closed.invalidate();
        assertThat(closed.append(state(1))).isEqualTo(SnapshotBuffer.Append.INVALID);
    }
    @Test void appendRacingReadyIsEitherBufferedOrLive() throws Exception {
        try (var pool = Executors.newFixedThreadPool(2)) {
            for (int i=0; i<100; i++) {
                var b = make(Clock.fixed(NOW, ZoneOffset.UTC)); var gate = new CountDownLatch(1);
                b.beginRead("connection", "user", "workspace", b.token()); b.finishRead(0, 0); b.apply("connection", "user", "workspace", b.token(), 0, 0);
                var append = pool.submit(() -> { gate.await(); return b.append(event(1,1)); });
                var drain = pool.submit(() -> { gate.await(); return b.next(); });
                gate.countDown(); var result = append.get(); var item = drain.get();
                if (result == SnapshotBuffer.Append.LIVE) assertThat(item.ready()).isTrue();
                else { assertThat(result).isEqualTo(SnapshotBuffer.Append.BUFFERED); assertThat(item.change()).isEqualTo(event(1,1)); assertThat(b.next().ready()).isTrue(); }
            }
        }
    }
}
