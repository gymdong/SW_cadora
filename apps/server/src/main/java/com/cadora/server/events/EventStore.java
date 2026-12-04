package com.cadora.server.events;

import com.cadora.server.protocol.TeamEventValidator;
import com.cadora.server.sync.TeamCommitBoundary;
import com.cadora.server.rules.PrivacyCheck;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.TreeMap;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/** Persistence boundary only: callers must authenticate the supplied principal. */
public final class EventStore {
    private static final JsonMapper JSON = new JsonMapper();
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final Clock clock;
    private final TeamCommitBoundary boundary;
    public EventStore(JdbcTemplate db, TransactionTemplate transactions, Clock clock) {
        this(db, transactions, clock, new TeamCommitBoundary(transactions.getTransactionManager()));
    }
    public EventStore(JdbcTemplate db, TransactionTemplate transactions, Clock clock, TeamCommitBoundary boundary) {
        this.db = db; this.clock = clock; this.boundary = boundary;
        // A return from publish must mean its own transaction has committed, even inside a caller transaction.
        this.tx = new TransactionTemplate(transactions.getTransactionManager());
        this.tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }
    public static final class Rejected extends RuntimeException {
        public final String code;
        public Rejected(String code) { super(code); this.code = code; }
    }
    public record Ack(String seq, boolean duplicate) {}
    public record Event(String seq, String stateRevision, JsonNode event) {}
    public record Replay(List<Event> events, boolean historyTruncated) {}
    private record Workspace(long seq, long revision, long deleted) {}
    private record Dedup(String workspace, String user, long seq, byte[] hash) {}

    public Ack publish(String principal, JsonNode input) {
        if (PrivacyCheck.check(input).stream().anyMatch(r -> !r.ok())) throw new Rejected("privacy_violation");
        if (!TeamEventValidator.valid(input)) throw new Rejected("invalid_request");
        if (!input.get("userId").asString().equals(principal)) throw new Rejected("forbidden");
        ObjectNode event = (ObjectNode) input.deepCopy();
        event.put("id", event.get("id").asString().toLowerCase(Locale.ROOT));
        if(event.has("agentRunId") && !event.get("agentRunId").isNull()) event.put("agentRunId",event.get("agentRunId").asString().toLowerCase(Locale.ROOT));
        String workspace = event.get("workspaceId").asString();
        // Hash the submitted normalized content, independently of current title-sharing settings.
        byte[] hash = digest(canonical(event));
        try { return boundary.commit(workspace, () -> publishLocked(principal, workspace, event, hash)); }
        catch (DuplicateKeyException race) {
            // Another workspace may have committed the same UUID while this transaction waited.
            return boundary.commit(workspace, () -> publishLocked(principal, workspace, event, hash));
        }
    }
    private TeamCommitBoundary.Result<Ack> publishLocked(String principal, String workspace, ObjectNode event, byte[] hash) {
        Workspace ws = lock(workspace);
        boolean shareTitle = authorize(workspace, principal);
        String id = event.get("id").asString();
        List<Dedup> previous = db.query("SELECT workspace_id,user_id,seq,content_hash FROM event_deduplication WHERE event_id=?", (r,n) -> new Dedup(r.getString(1),r.getString(2),r.getLong(3),r.getBytes(4)), id);
        if (!previous.isEmpty()) {
            Dedup old = previous.getFirst();
            if (!old.workspace().equals(workspace) || !old.user().equals(principal) || !MessageDigest.isEqual(old.hash(), hash)) throw new Rejected("event_id_conflict");
            return new TeamCommitBoundary.Result<>(new Ack(Long.toString(old.seq()), true), null);
        }
        long seq = Math.addExact(ws.seq(), 1), revision = Math.addExact(ws.revision(), 1);
        LocalDateTime now = now();
        if (!shareTitle && event.has("taskTitle")) event.putNull("taskTitle");
        db.update("INSERT INTO event_deduplication(event_id,workspace_id,user_id,seq,content_hash,received_at) VALUES(?,?,?,?,?,?)", id, workspace, principal, seq, hash, now);
        db.update("INSERT INTO team_events(workspace_id,seq,state_revision,event,received_at) VALUES(?,?,?,?,?)", workspace, seq, revision, JSON.writeValueAsString(event), now);
        boolean verified=new RunProjection(db).apply(workspace,principal,seq,event,now.minusDays(30));
        List<TeamCommitBoundary.Change> alerts=new AlertProjection(db).apply(workspace,principal,seq,revision,event,clock.instant(),verified);
        db.update("UPDATE workspaces SET last_event_seq=?,state_revision=? WHERE id=?", seq, revision, workspace);
        ObjectNode message = JSON.createObjectNode();
        message.put("t", "event"); message.put("seq", Long.toString(seq));
        message.put("stateRevision", Long.toString(revision)); message.set("event", event);
        return new TeamCommitBoundary.Result<>(new Ack(Long.toString(seq), false),
            new TeamCommitBoundary.Change(revision, seq, JSON.writeValueAsString(message),verified?null:principal),alerts);
    }
    public Replay replay(String principal, String workspace, String afterSeq, int limit) {
        if (afterSeq == null) afterSeq = "0";
        if (!afterSeq.matches("0|[1-9][0-9]*") || limit < 1 || limit > 500) throw new Rejected("invalid_request");
        final long cursor;
        try { cursor = Long.parseLong(afterSeq); } catch (NumberFormatException e) { throw new Rejected("invalid_request"); }
        Replay result = tx.execute(s -> {
            Workspace ws = lock(workspace); authorize(workspace, principal);
            ws = pruneLocked(workspace, ws);
            if (cursor > 0 && cursor < ws.deleted()) return null;
            List<Event> rows = db.query("SELECT e.seq,e.state_revision,e.event FROM team_events e WHERE e.workspace_id=? AND e.seq>? AND e.received_at>? AND (JSON_EXTRACT(e.event,'$.agentRunId') IS NULL OR JSON_TYPE(JSON_EXTRACT(e.event,'$.agentRunId'))='NULL' OR JSON_UNQUOTE(JSON_EXTRACT(e.event,'$.userId'))=? OR EXISTS (SELECT 1 FROM agent_runs r WHERE r.id=JSON_UNQUOTE(JSON_EXTRACT(e.event,'$.agentRunId')) AND r.workspace_id=e.workspace_id AND r.user_id=JSON_UNQUOTE(JSON_EXTRACT(e.event,'$.userId')))) ORDER BY e.seq LIMIT ?", (r,n) -> new Event(Long.toString(r.getLong(1)), Long.toString(r.getLong(2)), JSON.readTree(r.getString(3))), workspace, cursor, now().minusDays(30), principal, limit);
            return new Replay(rows, cursor == 0 && ws.deleted() > 0);
        });
        if (result == null) throw new Rejected("cursor_expired");
        return result;
    }
    /** Only the author can query IDs of their own retained events with a proven owner mismatch. */
    public List<String> ownershipConflicts(String principal,String workspace) {
        return tx.execute(status -> {
            lock(workspace); authorize(workspace,principal);
            return db.query("SELECT JSON_UNQUOTE(JSON_EXTRACT(e.event,'$.id')) FROM team_events e JOIN agent_runs r ON r.id=JSON_UNQUOTE(JSON_EXTRACT(e.event,'$.agentRunId')) WHERE e.workspace_id=? AND JSON_UNQUOTE(JSON_EXTRACT(e.event,'$.userId'))=? AND (r.workspace_id<>e.workspace_id OR r.user_id<>?) AND e.received_at>? ORDER BY e.seq",(r,n)->r.getString(1),workspace,principal,principal,now().minusDays(30));
        });
    }
    public List<JsonNode> runs(String principal,String workspace,boolean active) {
        return tx.execute(status -> { lock(workspace); authorize(workspace,principal); return new RunProjection(db).list(workspace,active); });
    }
    /** Run periodically; deletion and its high-water mark share the workspace lock. */
    public void prune(String workspace) {
        tx.executeWithoutResult(s -> {
            pruneLocked(workspace, lock(workspace));
        });
    }
    private Workspace pruneLocked(String workspace, Workspace ws) {
        LocalDateTime now = now();
        Long max = db.queryForObject("SELECT MAX(seq) FROM team_events WHERE workspace_id=? AND received_at<=?", Long.class, workspace, now.minusDays(30));
        long deleted = ws.deleted();
        if (max != null) {
            db.update("DELETE FROM team_events WHERE workspace_id=? AND received_at<=?", workspace, now.minusDays(30));
            deleted = Math.max(deleted, max);
            db.update("UPDATE workspaces SET deleted_event_seq=? WHERE id=?", deleted, workspace);
        }
        db.update("DELETE FROM event_deduplication WHERE workspace_id=? AND received_at<=?", workspace, now.minusDays(90));
        db.update("DELETE FROM alerts WHERE workspace_id=? AND created_at<=?", workspace, now.minusDays(30));
        return new Workspace(ws.seq(), ws.revision(), deleted);
    }
    private Workspace lock(String workspace) {
        List<Workspace> rows = db.query("SELECT last_event_seq,state_revision,deleted_event_seq FROM workspaces WHERE id=? FOR UPDATE", (r,n) -> new Workspace(r.getLong(1),r.getLong(2),r.getLong(3)), workspace);
        if (rows.isEmpty()) throw new Rejected("not_found");
        return rows.getFirst();
    }
    private boolean authorize(String workspace, String principal) {
        List<Boolean> rows = db.query("SELECT share_task_title FROM memberships WHERE workspace_id=? AND user_id=? AND role IN ('LEADER','MEMBER')", (r,n) -> r.getBoolean(1), workspace, principal);
        if (rows.isEmpty()) throw new Rejected("forbidden");
        return rows.getFirst();
    }
    private LocalDateTime now() { return LocalDateTime.ofInstant(clock.instant(), ZoneOffset.UTC); }
    private static byte[] digest(String value) {
        try { return MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)); }
        catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }
    private static String canonical(JsonNode node) {
        if (node.isObject()) {
            TreeMap<String, String> fields = new TreeMap<>();
            node.propertyNames().forEach(name -> fields.put(name, canonical(node.get(name))));
            List<String> parts = new ArrayList<>();
            fields.forEach((key, value) -> parts.add(JSON.writeValueAsString(key) + ":" + value));
            return "{" + String.join(",", parts) + "}";
        }
        if (node.isArray()) { List<String> parts = new ArrayList<>(); node.forEach(item -> parts.add(canonical(item))); return "[" + String.join(",", parts) + "]"; }
        return JSON.writeValueAsString(node);
    }
}
