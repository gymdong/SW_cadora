package com.cadora.server.events;

import com.cadora.server.sync.PresenceSource;
import com.cadora.server.sync.SnapshotStateProvider;
import java.time.*;
import java.util.List;
import org.springframework.boot.autoconfigure.condition.ConditionalOnBean;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/** Called with the workspace row locked inside the snapshot transaction. */
@Component
@ConditionalOnBean(PresenceSource.class)
@ConditionalOnProperty(name="cadora.sync.experimental-snapshot-provider",havingValue="true")
public class MysqlSnapshotStateProvider implements SnapshotStateProvider {
    private static final JsonMapper JSON=new JsonMapper();
    private final JdbcTemplate db; private final PresenceSource presence;
    public MysqlSnapshotStateProvider(JdbcTemplate db,PresenceSource presence) { this.db=db; this.presence=presence; }
    @Override public JsonNode read(String workspace,String recipient) {
        ObjectNode result=JSON.createObjectNode();
        var configs=db.query("SELECT c.version,c.config,c.author_id,c.created_at FROM workspaces w JOIN config_versions c ON c.workspace_id=w.id AND c.version=w.config_version WHERE w.id=?",(r,n)->{
            ObjectNode config=JSON.createObjectNode();config.put("version",r.getInt(1));config.set("config",JSON.readTree(r.getString(2)));config.put("authorId",r.getString(3));config.put("createdAt",r.getObject(4,LocalDateTime.class).toInstant(ZoneOffset.UTC).toString()); return config;
        },workspace);
        if(configs.isEmpty()) result.putNull("config"); else result.set("config",configs.getFirst());
        var members=result.putArray("members");
        db.query("SELECT m.user_id,u.display_name,m.role,m.applied_version,m.onboarding FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? ORDER BY m.user_id",r->{
            ObjectNode member=JSON.createObjectNode();String user=r.getString(1);member.put("userId",user);member.put("displayName",r.getString(2));member.put("role",r.getString(3));member.put("appliedVersion",r.getInt(4));String onboarding=r.getString(5);if(onboarding==null)member.putNull("onboarding");else member.set("onboarding",JSON.readTree(onboarding));member.put("online",presence.online(workspace,user));members.add(member);
        },workspace);
        var runs=result.putArray("activeRuns"); new RunProjection(db).list(workspace,true).forEach(runs::add);
        var alerts=result.putArray("alerts");
        List<JsonNode> own=db.query("SELECT payload,status FROM alerts WHERE workspace_id=? AND recipient_id=? AND created_at>? ORDER BY created_at,id",(r,n)->{ObjectNode alert=(ObjectNode)JSON.readTree(r.getString(1));alert.put("status",r.getString(2));return (JsonNode)alert;},workspace,recipient,LocalDateTime.now(ZoneOffset.UTC).minusDays(30));
        own.forEach(alerts::add); return result;
    }
}
