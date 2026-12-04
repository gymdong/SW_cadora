package com.cadora.server.auth;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;

/** 고정 시간 창 요청 수 제한. 요청자별 한도와 전체 한도를 함께 본다. 메모리 사용량은 키 수 상한으로 묶는다. */
final class RateLimiter {
    record Decision(boolean allowed, long retryAfterSeconds) {}
    private static final int MAX_KEYS = 10_000;
    private static final class Window { final Instant start; int count; Window(Instant start) { this.start = start; } }
    private final int perKey;
    private final int total;
    private final Duration window;
    private final Clock clock;
    private final Map<String, Window> keys = new HashMap<>();
    private Window all;

    RateLimiter(int perKey, int total, Duration window, Clock clock) {
        if (perKey < 1 || total < 1 || window.isNegative() || window.isZero()) throw new IllegalArgumentException("rate limit must be positive");
        this.perKey = perKey; this.total = total; this.window = window; this.clock = clock;
    }

    synchronized Decision acquire(String key) {
        Instant now = clock.instant();
        if (all == null || expired(all, now)) all = new Window(now);
        if (keys.size() >= MAX_KEYS) keys.values().removeIf(w -> expired(w, now));
        if (keys.size() >= MAX_KEYS) keys.clear();
        Window mine = keys.get(key);
        if (mine == null || expired(mine, now)) { mine = new Window(now); keys.put(key, mine); }
        if (mine.count >= perKey) return denied(mine, now);
        if (all.count >= total) return denied(all, now);
        mine.count++; all.count++;
        return new Decision(true, 0);
    }

    private boolean expired(Window w, Instant now) { return !now.isBefore(w.start.plus(window)); }
    private Decision denied(Window w, Instant now) { return new Decision(false, Math.max(1, Duration.between(now, w.start.plus(window)).toSeconds() + 1)); }
}
