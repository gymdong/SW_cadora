package com.cadora.server.sync;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.Base64;
import java.util.Deque;
import java.util.Objects;

/**
 * Connection-local recovery state. The owner must authenticate and authorize every operation,
 * register this buffer under the workspace serialization boundary before returning its token,
 * invoke append in commit order, and serialize outbound ready/live delivery. This class is not
 * an endpoint or a broadcast mechanism.
 */
public final class SnapshotBuffer {
    public enum Append { BUFFERED, LIVE, OVERFLOW, INVALID }
    private enum Phase { SUBSCRIBED, READING, READ, DRAINING, READY, INVALID }
    public record Change(long revision, Long eventSeq, String message) {
        public Change {
            if (revision < 0 || (eventSeq != null && eventSeq < 1)) throw new IllegalArgumentException("invalid sequence");
            Objects.requireNonNull(message);
        }
    }
    public record Drain(Change change, boolean ready) {}
    private static final int MAX_BUFFER = 500;
    private final String connection, user, workspace, token;
    private final Clock clock;
    private final Instant expires;
    private final Deque<Change> pending = new ArrayDeque<>();
    private Phase phase = Phase.SUBSCRIBED;
    private long snapshotSeq, snapshotRevision;

    public SnapshotBuffer(String connection, String user, String workspace, Clock clock) {
        this.connection = Objects.requireNonNull(connection);
        this.user = Objects.requireNonNull(user);
        this.workspace = Objects.requireNonNull(workspace);
        this.clock = Objects.requireNonNull(clock);
        this.expires = clock.instant().plus(Duration.ofSeconds(60));
        byte[] random = new byte[32];
        new SecureRandom().nextBytes(random);
        this.token = Base64.getUrlEncoder().withoutPadding().encodeToString(random);
    }
    public String token() { return token; }
    private boolean matches(String connection, String user, String workspace, String token) {
        return this.connection.equals(connection) && this.user.equals(user) && this.workspace.equals(workspace)
            && token != null && MessageDigest.isEqual(this.token.getBytes(StandardCharsets.US_ASCII), token.getBytes(StandardCharsets.US_ASCII));
    }
    private boolean expired() {
        if (phase != Phase.READY && phase != Phase.DRAINING && !clock.instant().isBefore(expires)) invalidate();
        return phase == Phase.INVALID;
    }
    /** Reserve the token before the consistent read; a failed read must call invalidate. */
    public synchronized boolean beginRead(String connection, String user, String workspace, String token) {
        if (expired() || phase != Phase.SUBSCRIBED || !matches(connection, user, workspace, token)) return false;
        phase = Phase.READING;
        return true;
    }
    public synchronized boolean finishRead(long seq, long revision) {
        if (expired() || phase != Phase.READING || seq < 0 || revision < 0) return false;
        snapshotSeq = seq;
        snapshotRevision = revision;
        phase = Phase.READ;
        return true;
    }
    public synchronized boolean apply(String connection, String user, String workspace, String token, long seq, long revision) {
        if (expired() || phase != Phase.READ || !matches(connection, user, workspace, token)
                || seq != snapshotSeq || revision != snapshotRevision) return false;
        phase = Phase.DRAINING;
        return true;
    }
    public synchronized Append append(Change change) {
        Objects.requireNonNull(change);
        if (expired()) return Append.INVALID;
        if (phase == Phase.READY) return Append.LIVE;
        if (pending.size() == MAX_BUFFER) { invalidate(); return Append.OVERFLOW; }
        pending.addLast(change);
        return Append.BUFFERED;
    }
    /** An empty result atomically switches to live delivery, so no append is lost at the boundary. */
    public synchronized Drain next() {
        if (phase != Phase.DRAINING) throw new IllegalStateException("not draining");
        while (!pending.isEmpty()) {
            Change change = pending.removeFirst();
            if (change.eventSeq() != null ? change.eventSeq() > snapshotSeq : change.revision() > snapshotRevision)
                return new Drain(change, false);
        }
        phase = Phase.READY;
        return new Drain(null, true);
    }
    /** Also used on connection close, permission loss, read failure or process teardown. */
    public synchronized void invalidate() { phase = Phase.INVALID; pending.clear(); }
}
