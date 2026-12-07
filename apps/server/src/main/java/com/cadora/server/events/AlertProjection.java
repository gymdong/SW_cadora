package com.cadora.server.events;

import com.cadora.server.rules.AlertRules;
import com.cadora.server.sync.TeamCommitBoundary;
import io.github.thibaultmeyer.cuid.CUID;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/** Shared-resource rules only, inside the already locked event transaction. */
final class AlertProjection {
    private static final JsonMapper JSON=new JsonMapper();
    private final JdbcTemplate db;
    AlertProjection(JdbcTemplate db) { this.db=db; }
    List<TeamCommitBoundary.Change> apply(String ws,String actor,long seq,long revision,JsonNode event,Instant now,boolean verified) {
        if(!verified || !event.get("type").asString().equals("file_change") || !Set.of("db-schema","dependency","infra").contains(event.get("category").asString())) return List.of();
        var configs=db.query("SELECT c.config FROM workspaces w JOIN config_versions c ON c.workspace_id=w.id AND c.version=w.config_version WHERE w.id=?",(r,n)->JSON.readTree(r.getString(1)),ws);
        if(configs.isEmpty() || configs.getFirst().get("repo")==null || configs.getFirst().get("repo").isNull()) return List.of();
        JsonNode branchNode=configs.getFirst().get("repo").get("baseBranch"); if(branchNode==null || !branchNode.isString()) return List.of();
        String base=branchNode.asString();
        db.update("DELETE FROM alerts WHERE workspace_id=? AND created_at<=?",ws,LocalDateTime.ofInstant(now.minus(java.time.Duration.ofDays(30)),ZoneOffset.UTC));
        List<AlertRules.Run> runs=db.query("SELECT id,user_id,run_status,task_title FROM agent_runs WHERE workspace_id=?",(r,n)->new AlertRules.Run(r.getString(1),r.getString(2),r.getString(3).equals("running"),r.getString(4),null),ws);
        List<String> recipients=db.queryForList("SELECT user_id FROM memberships WHERE workspace_id=? AND role IN ('LEADER','MEMBER') AND user_id<>?",String.class,ws,actor);
        String run=event.get("agentRunId").isNull()?null:event.get("agentRunId").asString();
        var file=new AlertRules.File(event.get("id").asString(),actor,run,event.get("relativePath").asString(),event.get("category").asString(),event.get("branch").asString());
        List<TeamCommitBoundary.Change> notifications=new ArrayList<>();
        for(String recipient:recipients) for(var alert:AlertRules.compute(new AlertRules.Input(recipient,base,runs,List.of(file)))) {
            byte[] hash=hash(alert.key());
            var existing=db.query("SELECT alert_key FROM alerts WHERE workspace_id=? AND recipient_id=? AND alert_key_hash=?",(r,n)->r.getString(1),ws,recipient,hash);
            if(!existing.isEmpty()) { if(!existing.getFirst().equals(alert.key())) throw new IllegalStateException("alert key hash collision"); continue; }
            String id=CUID.randomCUID1().toString(); ObjectNode payload=JSON.createObjectNode();
            payload.put("id",id); payload.put("workspaceId",ws); payload.put("recipientId",recipient); payload.put("key",alert.key()); payload.put("type",alert.type()); payload.put("severity",alert.severity()); payload.put("title",alert.title()); payload.put("fromUserId",actor); payload.put("rule",alert.rule());
            if(alert.file()!=null) payload.put("file",alert.file()); if(alert.branch()!=null) payload.put("branch",alert.branch());
            var evidence=payload.putArray("evidence"); evidence.add(event.get("id").asString()); var actions=payload.putArray("actions"); alert.actions().forEach(actions::add);
            payload.put("status","new"); payload.put("createdAt",now.toString());
            LocalDateTime time=LocalDateTime.ofInstant(now,ZoneOffset.UTC);
            db.update("INSERT INTO alerts(id,workspace_id,recipient_id,alert_key_hash,alert_key,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",id,ws,recipient,hash,alert.key(),JSON.writeValueAsString(payload),time,time);
            db.update("INSERT INTO alert_evidence(alert_id,event_id,event_seq,event) VALUES(?,?,?,?)",id,event.get("id").asString(),seq,JSON.writeValueAsString(event));
            ObjectNode notice=JSON.createObjectNode();notice.put("t","state.changed");notice.put("workspaceId",ws);notice.put("stateRevision",Long.toString(revision));notice.putArray("resources").add("alerts");
            notifications.add(new TeamCommitBoundary.Change(revision,null,JSON.writeValueAsString(notice),recipient));
        }
        return notifications;
    }
    private static byte[] hash(String value) { try { return MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)); } catch(NoSuchAlgorithmException e) { throw new IllegalStateException(e); } }
}
