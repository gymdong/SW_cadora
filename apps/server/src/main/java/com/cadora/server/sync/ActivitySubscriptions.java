package com.cadora.server.sync;

import com.cadora.server.auth.TokenService;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.stereotype.Component;

/** Internal activity subscription gate; a transport must close on failed() and on token expiry. */
@Component
@ConditionalOnProperty(name="cadora.auth.signing-key")
public class ActivitySubscriptions {
    private final TeamCommitBoundary boundary;
    private final JdbcTemplate db;
    private final TokenService tokens;
    public ActivitySubscriptions(TeamCommitBoundary boundary, JdbcTemplate db,
            @Value("${cadora.auth.signing-key}") String key) {
        this.boundary=boundary; this.db=db;
        this.tokens=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC());
    }
    public boolean allowed(String workspace, String accessToken) {
        try {
            String principal=tokens.authenticate(accessToken);
            return db.queryForObject("SELECT COUNT(*) FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? AND m.user_id=? AND m.role IN ('LEADER','MEMBER')",Integer.class,workspace,principal)>0;
        } catch (JwtException | IllegalArgumentException e) { return false; }
    }
    public boolean viewerAllowed(String workspace, String accessToken) {
        try {
            String principal=tokens.authenticate(accessToken);
            return db.queryForObject("SELECT COUNT(*) FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? AND m.user_id=? AND m.role=?",Integer.class,workspace,principal,"VIEWER")>0;
        } catch (JwtException | IllegalArgumentException e) { return false; }
    }
    /** Select the subscription scope while holding the registration boundary; invalidate it on role-scope changes. */
    public AutoCloseable subscribeForRole(String workspace, String accessToken, Consumer<Boolean> selected, TeamCommitBoundary.Observer observer) {
        final String principal;
        try { principal=tokens.authenticate(accessToken); }
        catch (JwtException | IllegalArgumentException e) { throw new SecurityException("unauthenticated"); }
        var initial=new AtomicReference<Boolean>();
        return boundary.subscribeAuthorized(workspace,observer,() -> {
            try { if (!tokens.authenticate(accessToken).equals(principal)) return false; }
            catch (JwtException | IllegalArgumentException e) { return false; }
            var rows=db.query("SELECT id FROM workspaces WHERE id=? FOR UPDATE",(r,n)->r.getString(1),workspace);
            if(rows.isEmpty()) return false;
            var roles=db.query("SELECT m.role FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? AND m.user_id=?",(r,n)->r.getString(1),workspace,principal);
            if(roles.isEmpty()) return false;
            String role=roles.getFirst();
            if(!role.equals("VIEWER") && !role.equals("MEMBER") && !role.equals("LEADER")) return false;
            boolean viewer=role.equals("VIEWER");
            if(initial.get()==null) { initial.set(viewer); selected.accept(viewer); }
            return initial.get()==viewer;
        });
    }
    public AutoCloseable subscribe(String workspace, String accessToken, TeamCommitBoundary.Observer observer) {
        final String principal;
        try { principal=tokens.authenticate(accessToken); }
        catch (JwtException | IllegalArgumentException e) { throw new SecurityException("unauthenticated"); }
        return boundary.subscribeAuthorized(workspace,observer,() -> {
            try { if (!tokens.authenticate(accessToken).equals(principal)) return false; }
            catch (JwtException | IllegalArgumentException e) { return false; }
            var rows=db.query("SELECT id FROM workspaces WHERE id=? FOR UPDATE",(r,n)->r.getString(1),workspace);
            if (rows.isEmpty()) return false;
            return db.queryForObject("SELECT COUNT(*) FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? AND m.user_id=? AND m.role IN ('LEADER','MEMBER')",Integer.class,workspace,principal)>0;
        });
    }
}
