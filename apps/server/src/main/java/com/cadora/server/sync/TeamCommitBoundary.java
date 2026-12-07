package com.cadora.server.sync;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Supplier;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.stereotype.Component;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Single-process ordering primitive, not a transport or authorization layer.
 * Every writer and subscription registration for a team must use the same instance.
 * Transaction work must also lock the workspace row before reading or mutating team state.
 * Observers must only enqueue nonblocking work and must not reenter this boundary.
 */
@Component
public final class TeamCommitBoundary {
    public record Change(long revision, Long eventSeq, String message, String recipientId, String liveMessage) {
        public Change(long revision, Long eventSeq, String message) { this(revision,eventSeq,message,null,null); }
        public Change(long revision, Long eventSeq, String message, String recipientId) { this(revision,eventSeq,message,recipientId,null); }
        public Change {
            if (revision < 1 || (eventSeq != null && eventSeq < 1)) throw new IllegalArgumentException("invalid sequence");
            Objects.requireNonNull(message);
        }
    }
    public record Result<T>(T value, Change change, List<Change> additional) {
        public Result(T value, Change change) { this(value,change,List.of()); }
    }
    public interface Observer {
        void committed(Change change);
        /** Implementations must close/invalidate the subscription when delivery fails. */
        void failed();
    }
    private static final int STRIPES = 256;
    private final ReentrantLock[] locks = new ReentrantLock[STRIPES];
    private final List<Map<String, Set<Observer>>> subscribers = new ArrayList<>(STRIPES);
    private final TransactionTemplate tx;

    public TeamCommitBoundary(PlatformTransactionManager manager) {
        tx = new TransactionTemplate(manager);
        tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        for (int i = 0; i < STRIPES; i++) { locks[i] = new ReentrantLock(); subscribers.add(new HashMap<>()); }
    }
    private int stripe(String workspace) { return (workspace.hashCode() & 0x7fffffff) % STRIPES; }

    /** The transaction commits before notification, while the same team remains serialized. */
    public <T> T commit(String workspace, Supplier<Result<T>> work) {
        Objects.requireNonNull(workspace); Objects.requireNonNull(work);
        int index = stripe(workspace); ReentrantLock lock = locks[index]; lock.lock();
        try {
            Result<T> result = tx.execute(status -> Objects.requireNonNull(work.get()));
            List<Change> changes=new ArrayList<>(); if(result.change()!=null) changes.add(result.change()); changes.addAll(result.additional());
            for(Change emitted:changes) {
                Set<Observer> active = subscribers.get(index).get(workspace);
                if (active != null) {
                    for (Observer observer : List.copyOf(active)) {
                        try { observer.committed(emitted); }
                        catch (RuntimeException failure) {
                            active.remove(observer);
                            try { observer.failed(); } catch (RuntimeException ignored) { /* already invalidated */ }
                        }
                    }
                    if (active.isEmpty()) subscribers.get(index).remove(workspace);
                }
            }
            return result.value();
        } finally { lock.unlock(); }
    }
    /** Serializes a final authorization check and delivery against team mutations. */
    public boolean runAuthorized(String workspace, Supplier<Boolean> authorized, Runnable delivery) {
        Objects.requireNonNull(workspace); Objects.requireNonNull(authorized); Objects.requireNonNull(delivery);
        ReentrantLock lock=locks[stripe(workspace)]; lock.lock();
        try { if(!Boolean.TRUE.equals(authorized.get())) return false; delivery.run(); return true; }
        finally { lock.unlock(); }
    }
    /** Delete the team in one transaction, then invalidate all listeners before unlocking. */
    public <T> T deleteTeam(String workspace, Supplier<T> work) {
        Objects.requireNonNull(workspace); Objects.requireNonNull(work);
        int index = stripe(workspace); ReentrantLock lock = locks[index]; lock.lock();
        try {
            T value = tx.execute(status -> Objects.requireNonNull(work.get()));
            Set<Observer> removed = subscribers.get(index).remove(workspace);
            if (removed != null) for (Observer observer : List.copyOf(removed)) {
                try { observer.failed(); } catch (RuntimeException ignored) { /* already removed */ }
            }
            return value;
        } finally { lock.unlock(); }
    }
    /** The caller validates the token; authorization must lock the workspace on registration
     * and check current membership on each delivery. A failed check invalidates the observer. */
    public AutoCloseable subscribeAuthorized(String workspace, Observer observer, Supplier<Boolean> authorized) {
        Objects.requireNonNull(workspace); Objects.requireNonNull(observer); Objects.requireNonNull(authorized);
        int index = stripe(workspace); ReentrantLock lock = locks[index]; lock.lock();
        try {
            if (!Boolean.TRUE.equals(tx.execute(status -> authorized.get()))) throw new SecurityException("forbidden");
            Observer guarded = new Observer() {
                public void committed(Change change) {
                    if (!Boolean.TRUE.equals(authorized.get())) throw new SecurityException("forbidden");
                    observer.committed(change);
                }
                public void failed() { observer.failed(); }
            };
            return subscribe(workspace, guarded);
        } finally { lock.unlock(); }
    }
    /** Register before releasing the same boundary used by commits. Close on disconnect. */
    public AutoCloseable subscribe(String workspace, Observer observer) {
        Objects.requireNonNull(workspace); Objects.requireNonNull(observer);
        int index = stripe(workspace); ReentrantLock lock = locks[index]; lock.lock();
        try { subscribers.get(index).computeIfAbsent(workspace, ignored -> new LinkedHashSet<>()).add(observer); }
        finally { lock.unlock(); }
        return () -> {
            lock.lock();
            try {
                Set<Observer> active = subscribers.get(index).get(workspace);
                if (active != null) { active.remove(observer); if (active.isEmpty()) subscribers.get(index).remove(workspace); }
            } finally { lock.unlock(); }
        };
    }
}
