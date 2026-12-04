package com.cadora.server.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

class RateLimiterTest {
    static final class MovingClock extends Clock {
        Instant now = Instant.parse("2026-12-04T00:00:00Z");
        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return this; }
        @Override public Instant instant() { return now; }
    }

    @Test
    void limitsEachClientAndEveryoneTogetherWithinTheWindow() {
        var clock = new MovingClock();
        var limiter = new RateLimiter(2, 3, Duration.ofMinutes(10), clock);
        assertThat(limiter.acquire("a").allowed()).isTrue();
        assertThat(limiter.acquire("a").allowed()).isTrue();
        var mine = limiter.acquire("a");
        assertThat(mine.allowed()).isFalse();
        assertThat(mine.retryAfterSeconds()).isEqualTo(601);
        assertThat(limiter.acquire("b").allowed()).isTrue();
        assertThat(limiter.acquire("c").allowed()).isFalse();
        clock.now = clock.now.plusSeconds(600);
        assertThat(limiter.acquire("a").allowed()).isTrue();
        assertThat(limiter.acquire("c").allowed()).isTrue();
    }
}
