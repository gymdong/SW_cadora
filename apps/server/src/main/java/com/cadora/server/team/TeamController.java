package com.cadora.server.team;

import com.cadora.server.auth.TokenService;
import com.cadora.server.sync.TeamCommitBoundary;
import org.springframework.beans.factory.annotation.Autowired;
import com.cadora.server.protocol.ConfigValidator;
import com.cadora.server.protocol.DomainValidator;
import com.cadora.server.protocol.InputRules;
import com.cadora.server.rules.PrivacyCheck;
import io.github.thibaultmeyer.cuid.CUID;
import java.nio.charset.StandardCharsets;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Clock;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

@RestController
@RequestMapping("/v1")
@ConditionalOnProperty(name="cadora.auth.signing-key")
public class TeamController {
    private final JdbcTemplate db;
    private com.cadora.server.sync.PresenceSource presence;
    @Autowired(required=false) void setPresence(com.cadora.server.sync.PresenceSource source) { this.presence=source; }
    private final TransactionTemplate tx;
    private final TeamCommitBoundary boundary;
    private final TokenService tokens;
    private final JsonMapper json = new JsonMapper();
    private static final Set<String> TYPES = Set.of("DEV_TEAM", "ASSIGNMENT", "CONTEST", "CUSTOM");
    private static final Set<String> ROLES = Set.of("LEADER", "MEMBER", "VIEWER");
    record Workspace(String id, String name, String type, int configVersion, String discordUrl) {}
    record Detail(String id, String name, String type, int configVersion, String discordUrl, String myRole) {}
    record Snapshot(int version, JsonNode config, String authorId, String createdAt) {}
    record Member(String userId, String displayName, String role, int appliedVersion, JsonNode onboarding, boolean online) {}
    record Invite(String id, String role, String expiresAt) {}
    record Preview(String workspaceName, String inviterName, String role, String expiresAt) {}
    record Invitation(String id, String code, String url, String expiresAt) {}
    record Accepted(Workspace workspace, Snapshot config) {}
    record StoredInvite(String id, String workspace, String role, String acceptedBy, LocalDateTime expires, LocalDateTime revoked, String createdBy) {}
    /** 초대 유효 기간 상한(30일). */
    static final int MAX_INVITE_HOURS = 720;
    /** 온보딩 상태 JSON 상한. 본문 1 MiB 상한보다 작게 잡아 멤버 행이 커지지 않게 한다. */
    private static final int MAX_ONBOARDING_CHARS = 64 * 1024;
    static class Failure extends RuntimeException {
        final HttpStatus status; final String code; final Map<String, Object> details;
        Failure(HttpStatus status, String code) { this(status, code, Map.of()); }
        Failure(HttpStatus status, String code, Map<String,Object> details) { this.status=status; this.code=code; this.details=details; }
    }
    public TeamController(JdbcTemplate db, PlatformTransactionManager manager, @Value("${cadora.auth.signing-key}") String key) {
        this(db, manager, key, new TeamCommitBoundary(manager));
    }
    @Autowired
    public TeamController(JdbcTemplate db, PlatformTransactionManager manager, @Value("${cadora.auth.signing-key}") String key, TeamCommitBoundary boundary) {
        this.db=db; this.tx=new TransactionTemplate(manager); this.boundary=boundary; this.tokens=new TokenService(key.getBytes(StandardCharsets.UTF_8), Clock.systemUTC());
    }
    @ExceptionHandler(Failure.class)
    ResponseEntity<?> failure(Failure e) {
        Map<String,Object> body = new LinkedHashMap<>(); body.put("code",e.code); body.put("message",e.code);
        if (!e.details.isEmpty()) body.put("details",e.details);
        return ResponseEntity.status(e.status).body(Map.of("error",body));
    }
    private static Failure bad() { return new Failure(HttpStatus.BAD_REQUEST,"invalid_request"); }
    private static Failure missing() { return new Failure(HttpStatus.NOT_FOUND,"not_found"); }
    private static Failure forbidden() { return new Failure(HttpStatus.FORBIDDEN,"forbidden"); }
    private String user(String header) {
        if (header == null || !header.startsWith("Bearer ") || header.length() <= 7 || header.substring(7).isBlank()) throw new Failure(HttpStatus.UNAUTHORIZED,"unauthenticated");
        try {
            String id=tokens.authenticate(header.substring(7));
            if (db.queryForObject("SELECT COUNT(*) FROM users WHERE id=?",Integer.class,id)==0) throw new Failure(HttpStatus.UNAUTHORIZED,"unauthenticated");
            return id;
        } catch (JwtException e) { throw new Failure(HttpStatus.UNAUTHORIZED,"unauthenticated"); }
    }
    private static String id() { return CUID.randomCUID1().toString(); }
    private static String string(JsonNode n, String key) { if (n==null || !n.isObject() || !n.has(key) || !n.get(key).isString()) throw bad(); return n.get(key).asString(); }
    private static void fields(JsonNode n, Set<String> required, Set<String> allowed) { if(n==null || !n.isObject() || !n.propertyNames().containsAll(required) || !allowed.containsAll(n.propertyNames())) throw bad(); }
    private static String name(JsonNode n) { String s=InputRules.text(string(n,"name"),100); if (s==null) throw bad(); return s; }
    private static String time(LocalDateTime t) { return t.toInstant(ZoneOffset.UTC).toString(); }
    private Workspace workspace(String id, boolean lock) {
        var rows=db.query("SELECT id,name,type,config_version,discord_url FROM workspaces WHERE id=?"+(lock?" FOR UPDATE":""),(r,n)->new Workspace(r.getString(1),r.getString(2),r.getString(3),r.getInt(4),r.getString(5)),id);
        if(rows.isEmpty()) throw missing(); return rows.getFirst();
    }
    private String role(String ws,String user) {
        var rows=db.query("SELECT role FROM memberships WHERE workspace_id=? AND user_id=?",(r,n)->r.getString(1),ws,user);
        if(rows.isEmpty()) throw missing(); return rows.getFirst();
    }
    private void leader(String ws,String user) { if(!role(ws,user).equals("LEADER")) throw forbidden(); }
    private static Detail detail(Workspace w,String role) { return new Detail(w.id,w.name,w.type,w.configVersion,w.discordUrl,role); }
    private static void config(JsonNode n) { if(!ConfigValidator.shared(n)) throw bad(); }

    @PostMapping("/workspaces")
    ResponseEntity<?> create(@RequestHeader(value="Authorization",required=false) String auth,@RequestBody JsonNode input) {
        String user=user(auth); fields(input,Set.of("name","type"),Set.of("name","type","config")); String name=name(input), type=string(input,"type");
        if(!TYPES.contains(type)) throw bad(); if(input.has("config")) config(input.get("config"));
        Workspace w=tx.execute(s->{String id=id(); int version=input.has("config")?1:0;
            db.update("INSERT INTO workspaces(id,name,type,config_version,created_at) VALUES(?,?,?,?,UTC_TIMESTAMP(6))",id,name,type,version);
            db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,'LEADER',UTC_TIMESTAMP(6))",id,user);
            if(version==1) db.update("INSERT INTO config_versions(workspace_id,version,config,author_id,summary,created_at) VALUES(?,1,?,?,?,UTC_TIMESTAMP(6))",id,json.writeValueAsString(input.get("config")),user,"");
            return new Workspace(id,name,type,version,null); });
        return ResponseEntity.status(HttpStatus.CREATED).body(w);
    }
    @GetMapping("/workspaces")
    List<Detail> list(@RequestHeader(value="Authorization",required=false) String auth) {
        String user=user(auth);
        return db.query("SELECT w.id,w.name,w.type,w.config_version,w.discord_url,m.role FROM workspaces w JOIN memberships m ON m.workspace_id=w.id WHERE m.user_id=? ORDER BY w.id",(r,n)->new Detail(r.getString(1),r.getString(2),r.getString(3),r.getInt(4),r.getString(5),r.getString(6)),user);
    }
    @GetMapping("/workspaces/{ws}")
    Detail get(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws) {String user=user(auth); Workspace w=workspace(ws,false); return detail(w,role(ws,user));}
    @PatchMapping("/workspaces/{ws}")
    Workspace patch(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws,@RequestBody JsonNode input) {
        String user=user(auth); role(ws,user); fields(input,Set.of(),Set.of("name","discordUrl")); if(input.isEmpty()) throw bad();
        String name=input.has("name")?name(input):null;
        if(input.has("discordUrl") && !(input.get("discordUrl").isNull() || input.get("discordUrl").isString())) throw bad();
        String url=input.has("discordUrl")&&!input.get("discordUrl").isNull()?input.get("discordUrl").asString():null;
        if(url!=null && !ConfigValidator.webUrl(input.get("discordUrl"))) throw bad();
        return boundary.commit(ws,()->{Workspace before=workspace(ws,true); leader(ws,user);
            boolean changed=(name!=null && !name.equals(before.name())) || (input.has("discordUrl") && !Objects.equals(url,before.discordUrl()));
            if(changed) {
                if(name!=null) db.update("UPDATE workspaces SET name=? WHERE id=?",name,ws);
                if(input.has("discordUrl")) db.update("UPDATE workspaces SET discord_url=? WHERE id=?",url,ws);
                db.update("UPDATE workspaces SET state_revision=state_revision+1 WHERE id=?",ws);
            }
            return new TeamCommitBoundary.Result<>(workspace(ws,false),null);});
    }
    @DeleteMapping("/workspaces/{ws}")
    ResponseEntity<?> delete(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws) {
        String user=user(auth); boundary.deleteTeam(ws,()->{workspace(ws,true);leader(ws,user);db.update("DELETE FROM workspaces WHERE id=?",ws);return Boolean.TRUE;}); return ResponseEntity.noContent().build();
    }
    private Member member(String ws,String user) {
        var rows=db.query("SELECT m.user_id,u.display_name,m.role,m.applied_version,m.onboarding FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? AND m.user_id=?",(r,n)->memberRow(ws,r),ws,user);
        if(rows.isEmpty()) throw missing(); return rows.getFirst();
    }
    private Member memberRow(String ws,ResultSet r) throws SQLException { String onboarding=r.getString(5), user=r.getString(1); return new Member(user,r.getString(2),r.getString(3),r.getInt(4),onboarding==null?null:json.readTree(onboarding),presence!=null && presence.online(ws,user)); }
    @GetMapping("/workspaces/{ws}/members")
    List<Member> members(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws) {
        String user=user(auth);
        var result=new java.util.concurrent.atomic.AtomicReference<List<Member>>();
        boundary.runAuthorized(ws,()->true,()-> {
            if(role(ws,user).equals("VIEWER")) throw forbidden();
            result.set(db.query("SELECT m.user_id,u.display_name,m.role,m.applied_version,m.onboarding FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? ORDER BY m.user_id",(r,n)->memberRow(ws,r),ws));
        });
        return result.get();
    }
    private void revokeInvitesBy(String ws,String user) {db.update("UPDATE invites SET revoked_at=UTC_TIMESTAMP(6) WHERE workspace_id=? AND created_by=? AND accepted_by IS NULL AND revoked_at IS NULL",ws,user);}
    private void protectLast(String ws,String target,String next) {
        Member m=member(ws,target);
        if(m.role.equals("LEADER") && !"LEADER".equals(next) && db.queryForObject("SELECT COUNT(*) FROM memberships WHERE workspace_id=? AND role='LEADER'",Integer.class,ws)==1) throw new Failure(HttpStatus.CONFLICT,"last_leader");
    }
    private <T> TeamCommitBoundary.Result<T> memberChange(String ws, String target, T value, boolean changed) {
        if (!changed) return new TeamCommitBoundary.Result<>(value,null);
        db.update("UPDATE workspaces SET state_revision=state_revision+1 WHERE id=?",ws);
        long revision=db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws);
        ObjectNode notice=json.createObjectNode(); notice.put("t","state.changed"); notice.put("workspaceId",ws);
        notice.put("stateRevision",Long.toString(revision)); notice.putArray("resources").add("members");
        ObjectNode live=json.createObjectNode(); live.put("t","member.updated"); live.put("workspaceId",ws); live.put("userId",target);
        return new TeamCommitBoundary.Result<>(value,new TeamCommitBoundary.Change(revision,null,json.writeValueAsString(notice),null,json.writeValueAsString(live)));
    }
    @PatchMapping("/workspaces/{ws}/members/{target}")
    Member changeRole(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws,@PathVariable String target,@RequestBody JsonNode input) {
        String user=user(auth); fields(input,Set.of("role"),Set.of("role")); String next=string(input,"role"); if(!ROLES.contains(next)) throw bad();
        return boundary.commit(ws,()->{workspace(ws,true);leader(ws,user);protectLast(ws,target,next); boolean changed=!member(ws,target).role().equals(next);
            if(changed) db.update("UPDATE memberships SET role=? WHERE workspace_id=? AND user_id=?",next,ws,target); if(!next.equals("LEADER")) revokeInvitesBy(ws,target); return memberChange(ws,target,member(ws,target),changed);});
    }
    @DeleteMapping("/workspaces/{ws}/members/{target}")
    ResponseEntity<?> removeMember(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws,@PathVariable String target) {
        String user=user(auth); boundary.commit(ws,()->{workspace(ws,true); if(!user.equals(target)) leader(ws,user); else role(ws,user); protectLast(ws,target,null); db.update("DELETE FROM memberships WHERE workspace_id=? AND user_id=?",ws,target); revokeInvitesBy(ws,target); return memberChange(ws,target,Boolean.TRUE,true);}); return ResponseEntity.noContent().build();
    }
    @GetMapping("/workspaces/{ws}/members/me/privacy")
    Map<String,Boolean> privacy(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws) {String user=user(auth);role(ws,user);return Map.of("shareTaskTitle",db.queryForObject("SELECT share_task_title FROM memberships WHERE workspace_id=? AND user_id=?",Boolean.class,ws,user));}
    @PatchMapping("/workspaces/{ws}/members/me/privacy")
    Map<String,Boolean> privacyUpdate(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws,@RequestBody JsonNode input) {
        String user=user(auth);fields(input,Set.of("shareTaskTitle"),Set.of("shareTaskTitle"));if(!input.get("shareTaskTitle").isBoolean())throw bad();
        return boundary.commit(ws,()->{workspace(ws,true);role(ws,user);boolean value=input.get("shareTaskTitle").asBoolean(); boolean previous=db.queryForObject("SELECT share_task_title FROM memberships WHERE workspace_id=? AND user_id=?",Boolean.class,ws,user);
            if(value!=previous) db.update("UPDATE memberships SET share_task_title=? WHERE workspace_id=? AND user_id=?",value,ws,user);return memberChange(ws,user,Map.of("shareTaskTitle",value),value!=previous);});
    }
    private Snapshot snapshot(String ws,int version,String role) {
        var rows=db.query("SELECT version,config,author_id,created_at FROM config_versions WHERE workspace_id=? AND version=?",(r,n)->{
            JsonNode config=json.readTree(r.getString(2));
            if(role.equals("VIEWER")) { ObjectNode filtered=json.createObjectNode(); for(String key:List.of("repo","pinnedTabs","materials","services")) filtered.set(key,config.get(key)); config=filtered; }
            return new Snapshot(r.getInt(1),config,r.getString(3),time(r.getObject(4,LocalDateTime.class)));
        },ws,version);
        if(rows.isEmpty()) throw missing(); return rows.getFirst();
    }
    @GetMapping("/workspaces/{ws}/config")
    Snapshot currentConfig(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws) {String user=user(auth);String role=role(ws,user);return snapshot(ws,workspace(ws,false).configVersion,role);}
    @GetMapping("/workspaces/{ws}/config/{version}")
    Snapshot getConfig(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws,@PathVariable int version) {String user=user(auth);String role=role(ws,user);if(version<1)throw bad();return snapshot(ws,version,role);}
    record History(int version,String authorId,String createdAt,String summary) {}
    @GetMapping("/workspaces/{ws}/config/history")
    List<History> historyRequest(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws,@RequestParam(required=false) String limit) {
        if(limit==null)limit="20";
        if(!limit.matches("[0-9]+"))throw bad();
        try {return history(auth,ws,new java.math.BigInteger(limit).intValueExact());} catch(NumberFormatException | ArithmeticException e){throw bad();}
    }
    List<History> history(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws,@RequestParam(defaultValue="20") int limit) {
        String user=user(auth); if(role(ws,user).equals("VIEWER")) throw forbidden(); if(limit<1||limit>100)throw bad();
        return db.query("SELECT version,author_id,created_at,summary FROM config_versions WHERE workspace_id=? ORDER BY version DESC LIMIT ?",(r,n)->new History(r.getInt(1),r.getString(2),time(r.getObject(3,LocalDateTime.class)),r.getString(4)),ws,limit);
    }
    @PutMapping("/workspaces/{ws}/config")
    Map<String,Integer> putConfig(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws,@RequestBody JsonNode input) {
        String user=user(auth);role(ws,user);fields(input,Set.of("baseVersion","config","summary"),Set.of("baseVersion","config","summary"));config(input.get("config"));
        JsonNode base=input.get("baseVersion"); if(!base.isIntegralNumber() || !base.canConvertToInt() || base.asInt()<0) throw bad();
        String summary=string(input,"summary"); if(summary.length()>1000 || PrivacyCheck.check(summary).stream().anyMatch(r->!r.ok())) throw bad();
        return boundary.commit(ws,()->{Workspace w=workspace(ws,true);leader(ws,user);if(base.asInt()!=w.configVersion)throw new Failure(HttpStatus.CONFLICT,"config_conflict",Map.of("current",w.configVersion));
            int version=w.configVersion+1;db.update("INSERT INTO config_versions(workspace_id,version,config,author_id,summary,created_at) VALUES(?,?,?,?,?,UTC_TIMESTAMP(6))",ws,version,json.writeValueAsString(input.get("config")),user,summary);
            db.update("UPDATE workspaces SET config_version=?,state_revision=state_revision+1 WHERE id=?",version,ws);
            long revision=db.queryForObject("SELECT state_revision FROM workspaces WHERE id=?",Long.class,ws);
            ObjectNode changed=json.createObjectNode(); changed.put("t","state.changed"); changed.put("workspaceId",ws); changed.put("stateRevision",Long.toString(revision)); changed.putArray("resources").add("config");
            ObjectNode live=json.createObjectNode();live.put("t","config.updated");live.put("workspaceId",ws);live.put("version",version);live.put("authorId",user);live.put("summary",summary);
            return new TeamCommitBoundary.Result<>(Map.of("version",version),new TeamCommitBoundary.Change(revision,null,json.writeValueAsString(changed),null,json.writeValueAsString(live)));});
    }
    @PutMapping("/workspaces/{ws}/members/me/sync")
    ResponseEntity<?> sync(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws,@RequestBody JsonNode input) {
        String user=user(auth);role(ws,user);fields(input,Set.of("appliedVersion","onboarding"),Set.of("appliedVersion","onboarding"));JsonNode version=input.get("appliedVersion");
        if(!version.isIntegralNumber() || !version.canConvertToInt() || version.asInt()<0 || input.get("onboarding").isNull()) throw bad();
        ObjectNode sample=json.createObjectNode();sample.put("userId",user);sample.put("displayName","");sample.put("role","MEMBER");sample.put("appliedVersion",version.asInt());sample.set("onboarding",input.get("onboarding"));sample.put("online",false);
        if(!DomainValidator.member(sample) || json.writeValueAsString(input.get("onboarding")).length()>MAX_ONBOARDING_CHARS || PrivacyCheck.check(input.get("onboarding")).stream().anyMatch(r->!r.ok()))throw bad();
        boundary.commit(ws,()->{Workspace w=workspace(ws,true);role(ws,user);int v=version.asInt();if(v>w.configVersion || (v>0 && db.queryForObject("SELECT COUNT(*) FROM config_versions WHERE workspace_id=? AND version=?",Integer.class,ws,v)==0))throw bad();
            Member before=member(ws,user); boolean changed=before.appliedVersion()!=v || !Objects.equals(before.onboarding(),input.get("onboarding"));
            if(changed) db.update("UPDATE memberships SET applied_version=?,onboarding=? WHERE workspace_id=? AND user_id=?",v,json.writeValueAsString(input.get("onboarding")),ws,user);
            return memberChange(ws,user,Boolean.TRUE,changed);});
        return ResponseEntity.noContent().build();
    }
    @PostMapping("/workspaces/{ws}/invites")
    ResponseEntity<?> invite(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws,@RequestBody JsonNode input) {
        String user=user(auth);fields(input,Set.of("role","expiresInHours"),Set.of("role","expiresInHours"));String inviteRole=string(input,"role");JsonNode hours=input.get("expiresInHours");
        if(!Set.of("MEMBER","VIEWER").contains(inviteRole)||!hours.isIntegralNumber()||!hours.canConvertToInt()||hours.asInt()<1 || hours.asInt()>MAX_INVITE_HOURS)throw bad();
        Invitation invite=tx.execute(s->{workspace(ws,true);leader(ws,user);String id=id(),code=tokens.newRefreshToken();LocalDateTime expires=LocalDateTime.now(ZoneOffset.UTC).plusHours(hours.asInt());
            db.update("INSERT INTO invites(id,workspace_id,code_hash,role,created_by,created_at,expires_at) VALUES(?,?,?,?,?,UTC_TIMESTAMP(6),?)",id,ws,TokenService.hashRefreshToken(code),inviteRole,user,expires);
            return new Invitation(id,code,"cadora://invite/"+code,time(expires));});return ResponseEntity.status(HttpStatus.CREATED).body(invite);
    }
    @GetMapping("/workspaces/{ws}/invites")
    List<Invite> invites(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String ws) {String user=user(auth);leader(ws,user);return db.query("SELECT id,role,expires_at FROM invites WHERE workspace_id=? AND accepted_by IS NULL AND revoked_at IS NULL AND expires_at>UTC_TIMESTAMP(6) ORDER BY created_at",(r,n)->new Invite(r.getString(1),r.getString(2),time(r.getObject(3,LocalDateTime.class))),ws);}
    private StoredInvite findInvite(String code,boolean lock) {
        if(code==null||code.isBlank())throw missing();var rows=db.query("SELECT id,workspace_id,role,accepted_by,expires_at,revoked_at,created_by FROM invites WHERE code_hash=?"+(lock?" FOR UPDATE":""),(r,n)->new StoredInvite(r.getString(1),r.getString(2),r.getString(3),r.getString(4),r.getObject(5,LocalDateTime.class),r.getObject(6,LocalDateTime.class),r.getString(7)),TokenService.hashRefreshToken(code));
        if(rows.isEmpty())throw missing();return rows.getFirst();
    }
    private void valid(StoredInvite i) {if(i.revoked!=null || !i.expires.isAfter(LocalDateTime.now(ZoneOffset.UTC)) || db.queryForObject("SELECT COUNT(*) FROM memberships WHERE workspace_id=? AND user_id=? AND role='LEADER'",Integer.class,i.workspace,i.createdBy)==0)throw new Failure(HttpStatus.GONE,"invite_expired");}
    @GetMapping("/invites/{code}")
    Preview preview(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String code) {
        user(auth);StoredInvite invite=findInvite(code,false);valid(invite);
        return db.queryForObject("SELECT w.name,u.display_name FROM invites i JOIN workspaces w ON w.id=i.workspace_id JOIN users u ON u.id=i.created_by WHERE i.id=?",(r,n)->new Preview(r.getString(1),r.getString(2),invite.role,time(invite.expires)),invite.id);
    }
    @DeleteMapping("/invites/{inviteId}")
    ResponseEntity<?> revoke(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String inviteId) {
        String user=user(auth);var found=db.query("SELECT workspace_id FROM invites WHERE id=?",(r,n)->r.getString(1),inviteId);if(found.isEmpty())throw missing();String ws=found.getFirst();
        tx.executeWithoutResult(s->{workspace(ws,true);leader(ws,user);if(db.update("UPDATE invites SET revoked_at=COALESCE(revoked_at,UTC_TIMESTAMP(6)) WHERE id=? AND workspace_id=?",inviteId,ws)==0)throw missing();});return ResponseEntity.noContent().build();
    }
    @PostMapping("/invites/{code}/accept")
    Accepted accept(@RequestHeader(value="Authorization",required=false) String auth,@PathVariable String code,@RequestBody JsonNode input) {
        String user=user(auth);fields(input,Set.of(),Set.of());StoredInvite lookup=findInvite(code,false);
        return boundary.commit(lookup.workspace,()->{Workspace w=workspace(lookup.workspace,true);StoredInvite invite=findInvite(code,true);
            if(invite.acceptedBy!=null && !invite.acceptedBy.equals(user))throw new Failure(HttpStatus.CONFLICT,"invite_already_used");
            if(invite.acceptedBy!=null && db.queryForObject("SELECT COUNT(*) FROM memberships WHERE workspace_id=? AND user_id=?",Integer.class,w.id,user)==0)throw new Failure(HttpStatus.GONE,"invite_expired");
            if(invite.acceptedBy==null)valid(invite);
            boolean added=false;
            if(invite.acceptedBy==null){added=db.queryForObject("SELECT COUNT(*) FROM memberships WHERE workspace_id=? AND user_id=?",Integer.class,w.id,user)==0; db.update("INSERT INTO memberships(workspace_id,user_id,role,joined_at) VALUES(?,?,?,UTC_TIMESTAMP(6)) ON DUPLICATE KEY UPDATE user_id=user_id",w.id,user,invite.role);db.update("UPDATE invites SET accepted_by=?,accepted_at=UTC_TIMESTAMP(6) WHERE id=?",user,invite.id);}
            String memberRole=role(w.id,user);return memberChange(w.id,user,new Accepted(w,w.configVersion==0?null:snapshot(w.id,w.configVersion,memberRole)),added);});
    }
}
