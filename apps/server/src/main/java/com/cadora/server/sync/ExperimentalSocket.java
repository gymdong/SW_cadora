package com.cadora.server.sync;

import com.cadora.server.auth.TokenService;
import com.cadora.server.protocol.ClientWsValidator;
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
import org.springframework.web.socket.server.HandshakeInterceptor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/** Opt-in transport scaffold: team subscriptions and publishing remain unavailable. */
@Configuration
@EnableWebSocket
@ConditionalOnProperty(name="cadora.sync.experimental-socket",havingValue="true")
public class ExperimentalSocket implements WebSocketConfigurer {
    private final TokenService tokens;
    private final JdbcTemplate db;
    private final JsonMapper json=new JsonMapper();
    private final ScheduledExecutorService timers=Executors.newSingleThreadScheduledExecutor(r -> { Thread t=new Thread(r,"sync-token-expiry"); t.setDaemon(true); return t; });
    private final Map<String,ScheduledFuture<?>> expiration=new ConcurrentHashMap<>();
    public ExperimentalSocket(JdbcTemplate db,@Value("${cadora.auth.signing-key}") String key) {
        this.db=db; this.tokens=new TokenService(key.getBytes(StandardCharsets.UTF_8),Clock.systemUTC());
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
                attributes.put("expires",expiry);
                return true;
            } catch (JwtException | IllegalArgumentException | IndexOutOfBoundsException e) { response.setStatusCode(HttpStatus.UNAUTHORIZED); return false; }
        }
        @Override public void afterHandshake(ServerHttpRequest request,ServerHttpResponse response,WebSocketHandler handler,Exception exception) {}
    }
    private class Handler extends TextWebSocketHandler {
        @Override public void afterConnectionEstablished(WebSocketSession session) throws Exception {
            session.setTextMessageSizeLimit(1024*1024);
            long delay=Math.max(0,(long)session.getAttributes().get("expires")*1000-System.currentTimeMillis());
            var task=timers.schedule(() -> { try { synchronized(session) { if(session.isOpen()) session.close(new CloseStatus(4001,"token expired")); } } catch(Exception ignored) {} },delay,TimeUnit.MILLISECONDS);
            expiration.put(session.getId(),task);
        }
        @Override protected void handleTextMessage(WebSocketSession session,TextMessage message) throws Exception {
            JsonNode request;
            try { request=json.readTree(message.getPayload()); } catch (RuntimeException e) { session.close(CloseStatus.POLICY_VIOLATION); return; }
            if (!ClientWsValidator.valid(request)) { session.close(CloseStatus.POLICY_VIOLATION); return; }
            String type=request.get("t").asString(), rid=request.get("rid").asString();
            boolean hello=Boolean.TRUE.equals(session.getAttributes().get("hello"));
            if (!hello) {
                if (!type.equals("hello")) { session.close(CloseStatus.POLICY_VIOLATION); return; }
                if (!request.get("workspaces").isEmpty()) { sendError(session,rid,"service_unavailable"); session.close(CloseStatus.SERVICE_RESTARTED); return; }
                session.getAttributes().put("hello",true);
                ObjectNode reply=json.createObjectNode(); reply.put("t","hello.ok"); reply.put("rid",rid); reply.put("serverTime",Instant.now().toString()); reply.putArray("subscriptions"); send(session,reply);
            } else if (type.equals("ping")) {
                ObjectNode reply=json.createObjectNode(); reply.put("t","pong"); reply.put("rid",rid); send(session,reply);
            } else sendError(session,rid,"service_unavailable");
        }
        private void sendError(WebSocketSession session,String rid,String code) throws Exception { ObjectNode e=json.createObjectNode(); e.put("t","error"); e.put("rid",rid); e.put("code",code); e.put("message",code); send(session,e); }
        private void send(WebSocketSession session,ObjectNode message) throws Exception { synchronized(session) { if(session.isOpen()) session.sendMessage(new TextMessage(json.writeValueAsString(message))); } }
        @Override public void afterConnectionClosed(WebSocketSession session,CloseStatus status) { ScheduledFuture<?> task=expiration.remove(session.getId()); if(task!=null) task.cancel(false); }
    }
}
