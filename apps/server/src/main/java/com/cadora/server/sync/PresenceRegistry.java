package com.cadora.server.sync;

import java.util.*;
import java.util.function.BooleanSupplier;
import java.util.concurrent.*;
import jakarta.annotation.PreDestroy;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/** Single-process connection state; mutations must run under the team commit boundary. */
@Component
@ConditionalOnProperty(name="cadora.sync.experimental-presence",havingValue="true")
public final class PresenceRegistry implements PresenceSource {
    private final JdbcTemplate db;
    private final TeamCommitBoundary boundary;
    private final JsonMapper json=new JsonMapper();
    private final Map<String,Map<String,Map<String,String>>> teams=new HashMap<>();
    private record Departure(String workspace,String user,String connection) {}
    private final Set<Departure> pending=ConcurrentHashMap.newKeySet();
    private final ScheduledExecutorService retry=Executors.newSingleThreadScheduledExecutor(r -> { Thread t=new Thread(r,"sync-presence-cleanup"); t.setDaemon(true); return t; });
    @ResponseStatus(HttpStatus.SERVICE_UNAVAILABLE)
    public static final class Unavailable extends RuntimeException {}
    private static final List<String> ORDER=List.of("active","background","sleep","elsewhere","offline");
    public PresenceRegistry(JdbcTemplate db,TeamCommitBoundary boundary) { this.db=db; this.boundary=boundary; retry.scheduleWithFixedDelay(this::retryDepartures,1,1,TimeUnit.SECONDS); }
    @PreDestroy public void shutdown() { retry.shutdownNow(); }
    @Override public synchronized boolean online(String ws,String user) { if(pending.stream().anyMatch(d -> d.workspace().equals(ws))) throw new Unavailable(); return !aggregate(sessions(ws,user)).equals("offline"); }
    private Map<String,String> sessions(String ws,String user) { return teams.getOrDefault(ws,Map.of()).getOrDefault(user,Map.of()); }
    private static String aggregate(Map<String,String> states) {
        for(String state:ORDER) if(states.containsValue(state)) return state;
        return "offline";
    }
    /** Called after a committed transaction and before the team boundary unlocks. */
    private synchronized void replace(String ws,String user,Map<String,String> states) {
        if(states.isEmpty()) {
            var users=teams.get(ws); if(users!=null) { users.remove(user); if(users.isEmpty()) teams.remove(ws); }
        } else teams.computeIfAbsent(ws,k->new HashMap<>()).put(user,new HashMap<>(states));
    }
    public boolean update(String ws,String user,String connection,String state,BooleanSupplier authorized) {
        return boundary.commit(ws,() -> {
            var rows=db.query("SELECT state_revision FROM workspaces WHERE id=? FOR UPDATE",(r,n)->r.getLong(1),ws);
            if(!authorized.getAsBoolean()) return new TeamCommitBoundary.Result<>(false,null);
            Map<String,String> previous; synchronized(this) { previous=new HashMap<>(sessions(ws,user)); }
            Map<String,String> next=new HashMap<>(previous);
            if(state.equals("offline")) next.remove(connection); else next.put(connection,state);
            if(previous.equals(next)) return new TeamCommitBoundary.Result<>(true,null);
            if(rows.isEmpty() && !state.equals("offline")) return new TeamCommitBoundary.Result<>(false,null);
            String before=aggregate(previous),after=aggregate(next);
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override public void afterCommit() { replace(ws,user,next); }
            });
            if(rows.isEmpty() || before.equals(after)) return new TeamCommitBoundary.Result<>(true,null);
            db.update("UPDATE workspaces SET state_revision=state_revision+1 WHERE id=?",ws);
            long revision=rows.getFirst()+1;
            ObjectNode message=json.createObjectNode(); message.put("t","presence"); message.put("workspaceId",ws); message.put("userId",user); message.put("state",after);
            return new TeamCommitBoundary.Result<>(true,new TeamCommitBoundary.Change(revision,null,json.writeValueAsString(message)));
        });
    }
    public void disconnect(String ws,String user,String connection) {
        Departure departure=new Departure(ws,user,connection); pending.add(departure); reconcile(departure);
    }
    private void retryDepartures() { for(Departure departure:pending) reconcile(departure); }
    private void reconcile(Departure departure) {
        try {
            if(update(departure.workspace(),departure.user(),departure.connection(),"offline",()->true)) pending.remove(departure);
        } catch(RuntimeException failure) { /* Keep reads unavailable until the committed removal succeeds. */ }
    }
}
