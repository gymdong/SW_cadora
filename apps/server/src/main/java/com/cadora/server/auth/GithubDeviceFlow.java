package com.cadora.server.auth;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Device codes and provider tokens never appear in logs or exceptions. */
final class GithubDeviceFlow {
    interface Provider { JsonNode device(String clientId) throws Exception; JsonNode poll(String clientId,String code) throws Exception; JsonNode user(String accessToken) throws Exception; }
    record Device(String deviceCode,String userCode,String verificationUri,int interval,int expiresIn) {}
    record Identity(String githubId,String displayName,String avatarUrl) {}
    record Poll(String status,Identity identity,int retryAfter) {}
    private static final class State { final Instant expires; Instant next; int interval; State(Instant now,int interval,int expires) {this.expires=now.plusSeconds(expires);this.interval=interval;this.next=now.plusSeconds(interval);} }
    private final String clientId; private final Provider provider; private final Clock clock;
    private final Map<String,State> states=new ConcurrentHashMap<>();
    GithubDeviceFlow(String clientId,Provider provider,Clock clock){this.clientId=clientId;this.provider=provider;this.clock=clock;}
    static final class Unavailable extends RuntimeException {}
    /** Client ID가 없어 로그인을 시작할 수 없다(일시 장애와 구분해 안내한다). */
    static final class NotConfigured extends RuntimeException {}
    /** 기기 코드 상태 보관 상한. 가득 차면 가장 먼저 만료될 항목부터 비운다. */
    static final int MAX_STATES=10000;
    /** GitHub 표시 이름 상한(코드 포인트). */
    static final int MAX_DISPLAY_NAME=100;
    boolean configured() {return !clientId.isBlank();}
    Device start() {
        if(clientId.isBlank())throw new NotConfigured();
        try {
            JsonNode n=provider.device(clientId);String code=text(n,"device_code"),userCode=text(n,"user_code"),uri=text(n,"verification_uri");int interval=positive(n,"interval"),expires=positive(n,"expires_in");
            if(!uri.equals("https://github.com/login/device"))throw new IllegalArgumentException();
            Instant now=clock.instant();states.entrySet().removeIf(e->!e.getValue().expires.isAfter(now));
            for(int i=0;i<3 && states.size()>=MAX_STATES;i++)states.entrySet().stream().min(Comparator.comparing(e->e.getValue().expires)).ifPresent(e->states.remove(e.getKey(),e.getValue()));
            states.put(TokenService.hashRefreshToken(code),new State(now,interval,expires));return new Device(code,userCode,uri,interval,expires);
        } catch(Exception e){throw new Unavailable();}
    }
    Poll poll(String code) {
        String hash=TokenService.hashRefreshToken(code);State state=states.get(hash);if(state==null)return new Poll("expired",null,0);
        synchronized(state) {
            if(states.get(hash)!=state || !state.expires.isAfter(clock.instant())){states.remove(hash,state);return new Poll("expired",null,0);}
            Instant now=clock.instant();if(now.isBefore(state.next))return new Poll("slow_down",null,(int)Math.max(1,Duration.between(now,state.next).toSeconds()+1));
            state.next=now.plusSeconds(state.interval);
            try {
                JsonNode result=provider.poll(clientId,code);
                if(result.has("error")) {
                    String error=text(result,"error");
                    return switch(error) {
                        case "authorization_pending" -> new Poll("pending",null,0);
                        case "slow_down" -> { state.interval+=5;state.next=now.plusSeconds(state.interval);yield new Poll("slow_down",null,state.interval); }
                        case "access_denied" -> {states.remove(hash,state);yield new Poll("denied",null,0);}
                        case "expired_token" -> {states.remove(hash,state);yield new Poll("expired",null,0);}
                        default -> throw new Unavailable();
                    };
                }
                JsonNode u=provider.user(text(result,"access_token"));
                JsonNode githubId=u.get("id");if(githubId==null || !githubId.isIntegralNumber() || githubId.asLong()<=0)throw new Unavailable();
                String login=text(u,"login"),display=u.has("name")&&u.get("name").isString()&&!u.get("name").asString().isBlank()?u.get("name").asString():login;
                String avatar=u.has("avatar_url")&&u.get("avatar_url").isString()?u.get("avatar_url").asString():null;
                if(avatar!=null && (avatar.length()>2048 || !avatar.startsWith("https://")))throw new Unavailable();
                states.remove(hash,state);return new Poll("success",new Identity(githubId.asString(),clamp(display,MAX_DISPLAY_NAME),avatar),0);
            } catch(Exception e){throw new Unavailable();}
        }
    }
    static String clamp(String value,int maxCodePoints) {return value.codePointCount(0,value.length())<=maxCodePoints?value:value.substring(0,value.offsetByCodePoints(0,maxCodePoints));}
    private static String text(JsonNode n,String field) {if(n==null || !n.has(field) || !n.get(field).isString() || n.get(field).asString().isBlank())throw new IllegalArgumentException();return n.get(field).asString();}
    private static int positive(JsonNode n,String field){if(n==null || !n.has(field) || !n.get(field).isIntegralNumber() || !n.get(field).canConvertToInt() || n.get(field).asInt()<=0)throw new IllegalArgumentException();return n.get(field).asInt();}
    static final class HttpProvider implements Provider {
        private final HttpClient http=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
        private final JsonMapper json=new JsonMapper();
        private String form(String value){return URLEncoder.encode(value,StandardCharsets.UTF_8);}
        private JsonNode post(String url,String body) throws Exception {
            var request=HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(10)).header("Accept","application/json").header("Content-Type","application/x-www-form-urlencoded").POST(HttpRequest.BodyPublishers.ofString(body)).build();return send(request);
        }
        private JsonNode send(HttpRequest request) throws Exception {var response=http.send(request,HttpResponse.BodyHandlers.ofString());if(response.statusCode()!=200)throw new Unavailable();return json.readTree(response.body());}
        public JsonNode device(String clientId) throws Exception {return post("https://github.com/login/device/code","client_id="+form(clientId)+"&scope=read%3Auser");}
        public JsonNode poll(String clientId,String code) throws Exception {return post("https://github.com/login/oauth/access_token","client_id="+form(clientId)+"&device_code="+form(code)+"&grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code");}
        public JsonNode user(String accessToken) throws Exception {return send(HttpRequest.newBuilder(URI.create("https://api.github.com/user")).timeout(Duration.ofSeconds(10)).header("Accept","application/vnd.github+json").header("User-Agent","Cadora").header("Authorization","Bearer "+accessToken).GET().build());}
    }
}
