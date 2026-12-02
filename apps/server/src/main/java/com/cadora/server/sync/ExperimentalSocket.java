package com.cadora.server.sync;

import com.cadora.server.auth.TokenService;
import com.cadora.server.protocol.ClientWsValidator;
import com.cadora.server.events.EventStore;
import com.cadora.server.rules.PrivacyCheck;
import java.util.*;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import jakarta.annotation.PreDestroy;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.Base64;
import java.util.Map;
import java.util.concurrent.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpStatus;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.web.socket.*;
import org.springframework.web.socket.config.annotation.*;
import org.springframework.web.socket.handler.TextWebSocketHandler;
import org.springframework.web.socket.adapter.standard.StandardWebSocketSession;
import java.util.function.Supplier;
import org.springframework.web.socket.server.HandshakeInterceptor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/** Opt-in transport: run and alert processing and snapshot recovery remain incomplete. */
@Configuration
@EnableWebSocket
@ConditionalOnProperty(name="cadora.sync.experimental-socket",havingValue="true")
public class ExperimentalSocket implements WebSocketConfigurer {
    private final TokenService tokens;
    private final JdbcTemplate db;
    private final ActivitySubscriptions subscriptions;
    private final TeamCommitBoundary boundary;
    private final EventStore events;
    private final Map<String,Connection> connections=new ConcurrentHashMap<>();
    private final JsonMapper json=new JsonMapper();
    private final ScheduledExecutorService timers=Executors.newSingleThreadScheduledExecutor(r -> { Thread t=new Thread(r,"sync-token-expiry"); t.setDaemon(true); return t; });
    private final Map<String,ScheduledFuture<?>> expiration=new ConcurrentHashMap<>();
    public ExperimentalSocket(JdbcTemplate db,@Value("${cadora.auth.signing-key}") String key, ActivitySubscriptions subscriptions, TeamCommitBoundary boundary, PlatformTransactionManager manager) {
        this.db=db; this.subscriptions=subscriptions; this.boundary=boundary; this.events=new EventStore(db,new TransactionTemplate(manager),Clock.systemUTC(),boundary); this.tokens=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC());
    }
    @Override public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(new Handler(),"/v1/ws").addInterceptors(new Auth());
    }
    @PreDestroy public void shutdown() { timers.shutdownNow(); }
    private class Auth implements HandshakeInterceptor {
        @Override public boolean beforeHandshake(ServerHttpRequest request,ServerHttpResponse response,WebSocketHandler handler,Map<String,Object> attributes) {
            String header=request.getHeaders().getFirst("Authorization");
            if (header==null || !header.startsWith("Bearer ")) { response.setStatusCode(HttpStatus.UNAUTHORIZED); return false; }
            try {
                String token=header.substring(7), principal=tokens.authenticate(token);
                if (db.queryForObject("SELECT COUNT(*) FROM users WHERE id=?",Integer.class,principal)==0) { response.setStatusCode(HttpStatus.UNAUTHORIZED); return false; }
                JsonNode claims=json.readTree(Base64.getUrlDecoder().decode(token.split("\\.")[1]));
                long expiry=claims.get("exp").asLong();
                attributes.put("expires",expiry); attributes.put("token",token); attributes.put("principal",principal);
                return true;
            } catch (JwtException | IllegalArgumentException | IndexOutOfBoundsException e) { response.setStatusCode(HttpStatus.UNAUTHORIZED); return false; }
        }
        @Override public void afterHandshake(ServerHttpRequest request,ServerHttpResponse response,WebSocketHandler handler,Exception exception) {}
    }
    private class Connection {
        final WebSocketSession socket; final String token,principal;
        final Map<String,Sub> teams=new ConcurrentHashMap<>();
        final Set<String> recoverable=ConcurrentHashMap.newKeySet();
        final Map<String,Recovery> recoveries=new ConcurrentHashMap<>();
        final ThreadPoolExecutor sender=new ThreadPoolExecutor(1,1,0,TimeUnit.SECONDS,new ArrayBlockingQueue<>(25100),r -> { Thread t=new Thread(r,"sync-ws-output"); t.setDaemon(true); return t; });
        Connection(WebSocketSession s) { socket=s; token=(String)s.getAttributes().get("token"); principal=(String)s.getAttributes().get("principal"); }
        void enqueue(Runnable task) { try { sender.execute(task); } catch (RejectedExecutionException e) { closeSocket(CloseStatus.SERVER_ERROR); } }
        void closeSocket(CloseStatus status) { try { synchronized(socket) { if(socket.isOpen()) socket.close(status); } } catch(Exception ignored) {} }
        void send(String data) { try { synchronized(socket) { if(socket.isOpen()) socket.sendMessage(new TextMessage(data)); } } catch(Exception e) { closeSocket(CloseStatus.SERVER_ERROR); } }
        boolean sendAuthorized(String workspace,Supplier<Boolean> authorized,Supplier<String> body) {
            synchronized(socket) {
                if(!socket.isOpen()) return false;
                if(!(socket instanceof StandardWebSocketSession standard)) { closeSocket(CloseStatus.SERVER_ERROR); return false; }
                var nativeSocket=standard.getNativeSession(jakarta.websocket.Session.class);
                if(nativeSocket==null) { closeSocket(CloseStatus.SERVER_ERROR); return false; }
                nativeSocket.getAsyncRemote().setSendTimeout(5000);
                var result=new java.util.concurrent.atomic.AtomicReference<Future<Void>>();
                boolean allowed=boundary.runAuthorized(workspace,authorized,() -> result.set(nativeSocket.getAsyncRemote().sendText(body.get())));
                if(!allowed) return false;
                try { result.get().get(5,TimeUnit.SECONDS); return true; }
                catch(Exception e) { result.get().cancel(true); closeSocket(CloseStatus.SERVER_ERROR); return false; }
            }
        }
        void cleanup() { for(Sub sub:teams.values()) sub.close(); teams.clear(); for(Recovery recovery:recoveries.values()) recovery.close(); recoveries.clear(); sender.shutdownNow(); }
    }
    private class Recovery {
        final Connection connection; final String workspace,rid; final SnapshotBuffer buffer;
        AutoCloseable registration; ScheduledFuture<?> expiry; boolean closed;
        Recovery(Connection c,String ws,String rid) { connection=c; workspace=ws; this.rid=rid; buffer=new SnapshotBuffer(c.socket.getId(),c.principal,ws,Clock.systemUTC()); }
        synchronized boolean install(AutoCloseable handle) { if(closed) { try { handle.close(); } catch(Exception ignored) {} return false; } registration=handle; return true; }
        void receive(TeamCommitBoundary.Change change) {
            var result=buffer.append(new SnapshotBuffer.Change(change.revision(),change.eventSeq(),change.message()));
            if(result==SnapshotBuffer.Append.OVERFLOW) { connection.enqueue(() -> { error(connection,"resync_required",rid,workspace); close(); }); }
        }
        void close() { AutoCloseable handle; ScheduledFuture<?> timer; synchronized(this) { if(closed) return; closed=true; buffer.invalidate(); handle=registration; registration=null; timer=expiry; expiry=null; }
            if(timer!=null) timer.cancel(false); if(handle!=null) try { handle.close(); } catch(Exception ignored) {} connection.recoveries.remove(workspace,this); }
    }
    private class Sub {
        final Connection connection; final String workspace; final List<TeamCommitBoundary.Change> pending=new ArrayList<>();
        AutoCloseable registration; boolean replaying=true,closed=false,viewer=false; int queued=0; long last;
        Sub(Connection connection,String workspace,long last) { this.connection=connection; this.workspace=workspace; this.last=last; }
        boolean install(AutoCloseable handle) { boolean active; synchronized(this) { active=!closed; if(active) registration=handle; } if(!active) { try { handle.close(); } catch(Exception ignored) {} } return active; }
        synchronized void receive(TeamCommitBoundary.Change change) {
            if(closed) return;
            if(replaying) {
                if(pending.size()>=500) { closed=true; pending.clear(); connection.enqueue(() -> { error(connection,"resync_required",null,workspace); close(); }); }
                else pending.add(change);
            } else deliver(change);
        }
        void deliver(TeamCommitBoundary.Change change) {
            if(viewer) {
                JsonNode msg=json.readTree(change.message()); boolean config=false;
                if(msg.has("resources") && msg.get("resources").isArray()) for(JsonNode resource:msg.get("resources")) if(resource.asString().equals("config")) config=true;
                if(!config) return;
            } else {
                if(change.eventSeq()!=null && change.eventSeq()<=last) return;
                if(change.eventSeq()!=null) last=change.eventSeq();
            }
            if(queued>=500) { closed=true; pending.clear(); connection.enqueue(() -> { error(connection,"resync_required",null,workspace); close(); }); return; }
            queued++;
            connection.enqueue(() -> {
                try {
                    synchronized(this) { if(closed) return; }
                    boolean sent=connection.sendAuthorized(workspace,() -> viewer?subscriptions.configAllowed(workspace,connection.token):subscriptions.allowed(workspace,connection.token),() -> {
                        if(!viewer) return change.message();
                        Integer version=db.queryForObject("SELECT config_version FROM workspaces WHERE id=?",Integer.class,workspace);
                        ObjectNode update=json.createObjectNode(); update.put("t","config.updated"); update.put("workspaceId",workspace); update.put("version",version); return json.writeValueAsString(update);
                    });
                    if(!sent) close();
                } finally { synchronized(this) { queued--; } }
            });
        }
        void finish(List<EventStore.Event> firstPage) {
            List<EventStore.Event> page=firstPage;
            try {
                while(true) {
                    for(var event:page) {
                        synchronized(this) { if(closed) return; }
                        long seq=Long.parseLong(event.seq()); if(seq<=last) continue;
                        ObjectNode message=json.createObjectNode(); message.put("t","event"); message.put("seq",event.seq()); message.put("stateRevision",event.stateRevision()); message.set("event",event.event());
                        String text=json.writeValueAsString(message);
                        if(!connection.sendAuthorized(workspace,() -> subscriptions.allowed(workspace,connection.token),() -> text)) { close(); return; }
                        last=seq;
                    }
                    if(page.size()<500) break;
                    page=events.replay(connection.principal,workspace,Long.toString(last),500).events();
                }
                synchronized(this) {
                    if(closed) return;
                    for(var change:pending) deliver(change);
                    pending.clear(); replaying=false;
                }
            } catch(EventStore.Rejected e) { error(connection,e.code,null,workspace); close(); }
        }
        void close() { AutoCloseable toClose; synchronized(this) { closed=true; pending.clear(); toClose=registration; registration=null; }
            if(toClose!=null) { try { toClose.close(); } catch(Exception ignored) {} } connection.teams.remove(workspace,this); }
    }
    private void error(Connection c,String code,String rid,String workspace) {
        ObjectNode e=json.createObjectNode(); e.put("t","error"); e.put("code",code); e.put("message",code); if(rid!=null)e.put("rid",rid); if(workspace!=null)e.put("workspaceId",workspace); c.send(json.writeValueAsString(e));
    }
    private class Handler extends TextWebSocketHandler {
        @Override public void afterConnectionEstablished(WebSocketSession session) throws Exception {
            session.setTextMessageSizeLimit(1024*1024); Connection c=new Connection(session); connections.put(session.getId(),c);
            long delay=Math.max(0,(long)session.getAttributes().get("expires")*1000-System.currentTimeMillis());
            var task=timers.schedule(() -> c.closeSocket(new CloseStatus(4001,"token expired")),delay,TimeUnit.MILLISECONDS); expiration.put(session.getId(),task);
        }
        @Override protected void handleTextMessage(WebSocketSession session,TextMessage message) throws Exception {
            Connection c=connections.get(session.getId()); if(c==null) return;
            JsonNode request;
            try { request=json.readTree(message.getPayload()); } catch(RuntimeException e) { c.closeSocket(CloseStatus.POLICY_VIOLATION); return; }
            if (request!=null && request.isObject() && request.has("t") && "event.publish".equals(request.get("t").asString()) && request.has("event") && PrivacyCheck.check(request.get("event")).stream().anyMatch(r -> !r.ok())) {
                String rid=request.has("rid") && request.get("rid").isString()?request.get("rid").asString():null; error(c,"privacy_violation",rid,null); return;
            }
            if (!ClientWsValidator.valid(request)) { c.closeSocket(CloseStatus.POLICY_VIOLATION); return; }
            String type=request.get("t").asString(), rid=request.get("rid").asString();
            boolean hello=Boolean.TRUE.equals(session.getAttributes().get("hello"));
            if(!hello) {
                if(!type.equals("hello")) { c.closeSocket(CloseStatus.POLICY_VIOLATION); return; }
                ObjectNode response=json.createObjectNode(); response.put("t","hello.ok"); response.put("rid",rid); response.put("serverTime",Instant.now().toString()); var statuses=response.putArray("subscriptions");
                Map<Sub,List<EventStore.Event>> histories=new LinkedHashMap<>();
                for(JsonNode item:request.get("workspaces")) {
                    String ws=item.get("id").asString(),cursor=item.get("afterSeq").asString(),status="subscribed";
                    Sub sub=new Sub(c,ws,Long.parseLong(cursor));
                    try {
                        var roles=db.query("SELECT role FROM memberships WHERE workspace_id=? AND user_id=?",(r,n)->r.getString(1),ws,c.principal);
                        sub.viewer=!roles.isEmpty() && roles.getFirst().equals("VIEWER");
                        TeamCommitBoundary.Observer observer=new TeamCommitBoundary.Observer() {
                            public void committed(TeamCommitBoundary.Change change) { sub.receive(change); }
                            public void failed() { c.enqueue(() -> { error(c,"forbidden",null,ws); sub.close(); }); }
                        };
                        AutoCloseable handle=sub.viewer?subscriptions.subscribeConfig(ws,c.token,observer):subscriptions.subscribe(ws,c.token,observer);
                        if(!sub.install(handle)) throw new SecurityException("forbidden");
                        c.teams.put(ws,sub); synchronized(sub) { if(sub.closed) c.teams.remove(ws,sub); }
                        histories.put(sub,sub.viewer?List.of():events.replay(c.principal,ws,cursor,500).events());
                    } catch(SecurityException e) { status=db.queryForObject("SELECT COUNT(*) FROM workspaces WHERE id=?",Integer.class,ws)==0?"not_found":"forbidden"; sub.close(); }
                    catch(EventStore.Rejected e) { status=e.code.equals("cursor_expired")?"recovery_required":e.code; if(status.equals("recovery_required")) c.recoverable.add(ws); sub.close(); }
                    var result=statuses.addObject(); result.put("workspaceId",ws); result.put("status",status);
                }
                session.getAttributes().put("hello",true); c.send(json.writeValueAsString(response));
                histories.forEach(Sub::finish);
            } else if(type.equals("snapshot.subscribe")) {
                String ws=request.get("workspaceId").asString();
                if(!c.recoverable.contains(ws) || c.recoveries.containsKey(ws)) { error(c,"snapshot_invalid",rid,ws); return; }
                Recovery recovery=new Recovery(c,ws,rid);
                try {
                    AutoCloseable handle=subscriptions.subscribe(ws,c.token,new TeamCommitBoundary.Observer() {
                        public void committed(TeamCommitBoundary.Change change) { recovery.receive(change); }
                        public void failed() { c.enqueue(() -> { error(c,"forbidden",rid,ws); recovery.close(); }); }
                    });
                    if(!recovery.install(handle)) { error(c,"snapshot_invalid",rid,ws); return; }
                    c.recoveries.put(ws,recovery);
                    synchronized(recovery) { if(recovery.closed) c.recoveries.remove(ws,recovery); else recovery.expiry=timers.schedule(recovery::close,60,TimeUnit.SECONDS); }
                    ObjectNode reply=json.createObjectNode(); reply.put("t","snapshot.subscribed"); reply.put("rid",rid); reply.put("workspaceId",ws); reply.put("snapshotToken",recovery.buffer.token()); c.send(json.writeValueAsString(reply));
                } catch(SecurityException e) { recovery.close(); error(c,"forbidden",rid,ws); }
            } else if(type.equals("snapshot.apply")) {
                error(c,"snapshot_invalid",rid,request.get("workspaceId").asString());
            } else if(type.equals("ping")) {
                ObjectNode reply=json.createObjectNode(); reply.put("t","pong"); reply.put("rid",rid); c.send(json.writeValueAsString(reply));
            } else if(type.equals("event.publish")) {
                ObjectNode event=(ObjectNode)request.get("event").deepCopy(); event.put("userId",c.principal); String workspace=event.get("workspaceId").asString();
                if(!c.teams.containsKey(workspace)) { error(c,"forbidden",rid,workspace); return; }
                try { EventStore.Ack ack=events.publish(c.principal,event); ObjectNode reply=json.createObjectNode(); reply.put("t","ack"); reply.put("rid",rid); reply.put("eventId",event.get("id").asString().toLowerCase(Locale.ROOT)); reply.put("seq",ack.seq()); c.send(json.writeValueAsString(reply)); }
                catch(EventStore.Rejected e) { error(c,e.code,rid,workspace); }
            } else error(c,"service_unavailable",rid,null);
        }
        @Override public void afterConnectionClosed(WebSocketSession session,CloseStatus status) { ScheduledFuture<?> task=expiration.remove(session.getId()); if(task!=null)task.cancel(false); Connection c=connections.remove(session.getId()); if(c!=null)c.cleanup(); }
    }
}
