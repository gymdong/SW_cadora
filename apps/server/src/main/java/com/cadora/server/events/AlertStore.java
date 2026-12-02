package com.cadora.server.events;

import com.cadora.server.rules.PrivacyCheck;
import com.cadora.server.sync.TeamCommitBoundary;
import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/** Recipient-only alert operations; creation is part of the event transaction. */
public final class AlertStore {
    private static final JsonMapper JSON=new JsonMapper();
    private final JdbcTemplate db; private final TeamCommitBoundary boundary; private final TransactionTemplate read; private final Clock clock;
    public AlertStore(JdbcTemplate db,PlatformTransactionManager manager,TeamCommitBoundary boundary,Clock clock) { this.db=db; this.boundary=boundary; this.read=new TransactionTemplate(manager); this.clock=clock; }
    private LocalDateTime cutoff() { return LocalDateTime.ofInstant(clock.instant().minus(Duration.ofDays(30)),ZoneOffset.UTC); }
    private void authorize(String ws,String user) {
        if(db.query("SELECT id FROM workspaces WHERE id=? FOR UPDATE",(r,n)->r.getString(1),ws).isEmpty()) throw new EventStore.Rejected("not_found");
        if(db.queryForObject("SELECT COUNT(*) FROM memberships WHERE workspace_id=? AND user_id=? AND role IN ('LEADER','MEMBER')",Integer.class,ws,user)==0) throw new EventStore.Rejected("forbidden");
    }
    private String workspace(String id,String user) {
        var rows=db.query("SELECT workspace_id FROM alerts WHERE id=? AND recipient_id=? AND created_at>?",(r,n)->r.getString(1),id,user,cutoff());
        if(rows.isEmpty()) throw new EventStore.Rejected("not_found"); return rows.getFirst();
    }
    private JsonNode current(String id,String ws,String user) {
        var rows=db.query("SELECT payload,status FROM alerts WHERE id=? AND workspace_id=? AND recipient_id=? AND created_at>?",(r,n)->{ ObjectNode payload=(ObjectNode)JSON.readTree(r.getString(1)); payload.put("status",r.getString(2)); return (JsonNode)payload; },id,ws,user,cutoff());
        if(rows.isEmpty()) throw new EventStore.Rejected("not_found"); return rows.getFirst();
    }
    public List<JsonNode> list(String user,String ws,Set<String> statuses) {
        if(!Set.of("NEW","NOTIFIED","DISMISSED","HANDLED").containsAll(statuses)) throw new EventStore.Rejected("invalid_request");
        return read.execute(s -> { authorize(ws,user); var rows=db.query("SELECT payload,status FROM alerts WHERE workspace_id=? AND recipient_id=? AND created_at>? ORDER BY created_at DESC,id",(r,n)->{ ObjectNode payload=(ObjectNode)JSON.readTree(r.getString(1)); payload.put("status",r.getString(2)); return (JsonNode)payload; },ws,user,cutoff());
            return statuses.isEmpty()?rows:rows.stream().filter(a->statuses.contains(a.get("status").asString().toUpperCase(Locale.ROOT))).toList(); });
    }
    public List<JsonNode> evidence(String user,String id) {
        String ws=workspace(id,user);
        return read.execute(s -> { authorize(ws,user); current(id,ws,user); return db.query("SELECT event FROM alert_evidence WHERE alert_id=? ORDER BY event_seq",(r,n)->JSON.readTree(r.getString(1)),id); });
    }
    public JsonNode action(String user,String id,String action) {
        if(!Set.of("dismiss","notified","handled").contains(action)) throw new EventStore.Rejected("invalid_request");
        String ws=workspace(id,user);
        return boundary.commit(ws,() -> { authorize(ws,user); JsonNode old=current(id,ws,user); String state=old.get("status").asString();
            String target=switch(action) { case "dismiss" -> "dismissed"; case "notified" -> "notified"; default -> "handled"; };
            if(state.equals(target)) return new TeamCommitBoundary.Result<>(old,null);
            boolean allowed=(state.equals("new") && Set.of("dismissed","notified","handled").contains(target)) || (state.equals("notified") && Set.of("dismissed","handled").contains(target));
            if(!allowed) throw new EventStore.Rejected("alert_state_conflict");
            db.update("UPDATE alerts SET status=?,updated_at=? WHERE id=?",target,LocalDateTime.ofInstant(clock.instant(),ZoneOffset.UTC),id);
            return changed(ws,user,current(id,ws,user)); });
    }
    public void feedback(String user,String id,boolean useful,String note) {
        if(note!=null && PrivacyCheck.check(note).stream().anyMatch(r->!r.ok())) throw new EventStore.Rejected("privacy_violation");
        String ws=workspace(id,user);
        boundary.commit(ws,() -> { authorize(ws,user); current(id,ws,user); db.update("UPDATE alerts SET feedback=?,feedback_note=?,updated_at=? WHERE id=?",useful,note,LocalDateTime.ofInstant(clock.instant(),ZoneOffset.UTC),id); return changed(ws,user,Boolean.TRUE); });
    }
    private <T> TeamCommitBoundary.Result<T> changed(String ws,String user,T value) {
        db.update("UPDATE workspaces SET state_revision=state_revision+1 WHERE id=?",ws); long rev=db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws);
        ObjectNode message=JSON.createObjectNode();message.put("t","state.changed");message.put("workspaceId",ws);message.put("stateRevision",Long.toString(rev));message.putArray("resources").add("alerts");
        return new TeamCommitBoundary.Result<>(value,new TeamCommitBoundary.Change(rev,null,JSON.writeValueAsString(message),user));
    }
}
