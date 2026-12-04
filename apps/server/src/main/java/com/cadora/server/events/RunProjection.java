package com.cadora.server.events;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Locale;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/** Called inside the event transaction while the workspace row is locked. */
final class RunProjection {
    private static final JsonMapper JSON=new JsonMapper();
    private final JdbcTemplate db;
    RunProjection(JdbcTemplate db) { this.db=db; }
    private record Owner(String workspace,String user) {}
    boolean apply(String workspace,String user,long seq,JsonNode event,LocalDateTime cutoff) {
        JsonNode runNode=event.get("agentRunId"); if(runNode==null || runNode.isNull()) return true;
        String runId=runNode.asString().toLowerCase(Locale.ROOT), type=event.get("type").asString();
        List<Owner> owner=db.query("SELECT workspace_id,user_id FROM agent_runs WHERE id=?",(r,n)->new Owner(r.getString(1),r.getString(2)),runId);
        if(!owner.isEmpty() && (!owner.getFirst().workspace().equals(workspace) || !owner.getFirst().user().equals(user))) throw new EventStore.Rejected("forbidden");
        if(owner.isEmpty()) {
            if(!type.equals("agent_run")) return false;
            db.update("INSERT INTO agent_runs(id,workspace_id,user_id,tool,task_title,branch,run_status,observe_level,last_event_seq) VALUES(?,?,?,?,?,?,?,?,?)",runId,workspace,user,event.get("tool").asString(),title(event),event.get("branch").asString(),event.get("status").asString(),event.get("observe").asString(),seq);
            // Previously unverified status/activity is replayed only for this exact team and owner.
            var pending=db.query("SELECT seq,event FROM team_events WHERE workspace_id=? AND seq<? AND received_at>? AND JSON_UNQUOTE(JSON_EXTRACT(event,'$.agentRunId'))=? AND JSON_UNQUOTE(JSON_EXTRACT(event,'$.userId'))=? ORDER BY seq",(r,n)->new Pending(r.getLong(1),JSON.readTree(r.getString(2))),workspace,seq,cutoff,runId,user);
            for(Pending item:pending) applyKnown(runId,item.seq(),item.event(),false);
            return true;
        }
        applyKnown(runId,seq,event,true);
        return true;
    }
    private record Pending(long seq,JsonNode event) {}
    private void applyKnown(String id,long seq,JsonNode e,boolean updateSeq) {
        switch(e.get("type").asString()) {
            case "agent_run" -> db.update("UPDATE agent_runs SET tool=?,task_title=?,branch=?,run_status=?,observe_level=?,last_event_seq=? WHERE id=?",e.get("tool").asString(),title(e),e.get("branch").asString(),e.get("status").asString(),e.get("observe").asString(),seq,id);
            case "agent_status" -> db.update("UPDATE agent_runs SET agent_status=?,status_source=?"+(updateSeq?",last_event_seq=?":"")+" WHERE id=?",updateSeq?new Object[]{e.get("status").asString(),e.get("source").asString(),seq,id}:new Object[]{e.get("status").asString(),e.get("source").asString(),id});
            case "agent_activity" -> db.update("UPDATE agent_runs SET last_activity_at=?"+(updateSeq?",last_event_seq=?":"")+" WHERE id=?",updateSeq?new Object[]{e.get("at").asString(),seq,id}:new Object[]{e.get("at").asString(),id});
            default -> { }
        }
    }
    private static String title(JsonNode e) { return e.get("taskTitle").isNull()?null:e.get("taskTitle").asString(); }
    List<JsonNode> list(String workspace,boolean active) {
        return db.query("SELECT id,user_id,tool,task_title,branch,run_status,agent_status,observe_level,last_activity_at FROM agent_runs WHERE workspace_id=?"+(active?" AND run_status='running'":"")+" ORDER BY id",(r,n)->{
            ObjectNode out=JSON.createObjectNode();out.put("id",r.getString(1));out.put("workspaceId",workspace);out.put("userId",r.getString(2));out.put("tool",r.getString(3));
            String title=r.getString(4);if(title==null)out.putNull("taskTitle");else out.put("taskTitle",title);out.put("branch",r.getString(5));out.put("runStatus",r.getString(6));out.put("agentStatus",r.getString(7));out.put("observe",r.getString(8));
            String at=r.getString(9);if(at==null)out.putNull("lastActivityAt");else out.put("lastActivityAt",at);return out;
        },workspace);
    }
}
