package com.cadora.server.protocol;

import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/** 서버가 전송하는 복구·알림 메시지 형식의 공통 검사. */
public final class ServerWsValidator {
    private static final Pattern UUID4 = Pattern.compile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$");
    private ServerWsValidator() {}
    private static boolean fields(JsonNode n, String... names) { return n != null && n.isObject() && new HashSet<>(n.propertyNames()).equals(Set.of(names)); }
    private static boolean id(JsonNode n) { return n != null && n.isString() && !n.asString().isEmpty(); }
    private static boolean value(JsonNode n, String... allowed) { return id(n) && Set.of(allowed).contains(n.asString()); }
    private static boolean unsigned(JsonNode n) { return id(n) && n.asString().matches("0|[1-9][0-9]*"); }
    private static boolean date(JsonNode n) { try { if (!id(n)) return false; OffsetDateTime.parse(n.asString()); return true; } catch (DateTimeParseException ex) { return false; } }
    private static boolean number(JsonNode n) { return n != null && n.isNumber() && Double.isFinite(n.asDouble()) && n.asDouble() >= 0 && n.asDouble() <= 9007199254740991D && Math.rint(n.asDouble()) == n.asDouble(); }
    private static boolean uuid(JsonNode n) { return id(n) && UUID4.matcher(n.asString()).matches(); }
    private static boolean optionalIds(JsonNode n, String... keys) { for (String key : keys) if (n.has(key) && !id(n.get(key))) return false; return true; }
    private static boolean containsOnly(JsonNode n, Set<String> required, Set<String> optional) {
        if (n == null || !n.isObject()) return false;
        Set<String> keys = new HashSet<>(n.propertyNames());
        if (!keys.containsAll(required)) return false;
        keys.removeAll(required); keys.removeAll(optional);
        return keys.isEmpty();
    }
    public static boolean valid(JsonNode n) {
        if (n == null || !n.isObject() || !id(n.get("t"))) return false;
        return switch (n.get("t").asString()) {
            case "hello.ok" -> hello(n);
            case "snapshot.subscribed" -> fields(n, "t", "rid", "workspaceId", "snapshotToken") && id(n.get("rid")) && id(n.get("workspaceId")) && id(n.get("snapshotToken"));
            case "snapshot.ready" -> fields(n, "t", "rid", "workspaceId", "snapshotSeq", "stateRevision") && id(n.get("rid")) && id(n.get("workspaceId")) && SequenceValidator.valid(n.get("snapshotSeq")) && unsigned(n.get("stateRevision"));
            case "state.changed" -> state(n);
            case "member.updated" -> fields(n, "t", "workspaceId", "userId") && id(n.get("workspaceId")) && id(n.get("userId"));
            case "config.updated" -> (fields(n, "t", "workspaceId", "version") || fields(n, "t", "workspaceId", "version", "authorId", "summary")) && id(n.get("workspaceId")) && number(n.get("version")) && (!n.has("authorId") || (id(n.get("authorId")) && n.get("summary").isString()));
            case "pong" -> fields(n, "t") || (fields(n, "t", "rid") && id(n.get("rid")));
            case "event" -> fields(n, "t", "seq", "stateRevision", "event") && SequenceValidator.valid(n.get("seq")) && unsigned(n.get("stateRevision")) && TeamEventValidator.valid(n.get("event"));
            case "ack" -> fields(n, "t", "rid", "eventId", "seq") && id(n.get("rid")) && uuid(n.get("eventId")) && SequenceValidator.valid(n.get("seq"));
            case "presence" -> fields(n, "t", "workspaceId", "userId", "state") && id(n.get("workspaceId")) && id(n.get("userId")) && value(n.get("state"), "active", "background", "sleep", "elsewhere", "offline");
            case "alert.caused" -> fields(n, "t", "alertId", "recipientId", "type") && id(n.get("alertId")) && id(n.get("recipientId")) && value(n.get("type"), "db", "dep", "env", "sim");
            case "alert" -> fields(n, "t", "alert") && alert(n.get("alert"));
            case "error" -> containsOnly(n, Set.of("t", "code", "message"), Set.of("rid", "workspaceId")) && id(n.get("code")) && n.get("message").isString() && optionalIds(n, "rid", "workspaceId");
            default -> false;
        };
    }
    private static boolean alert(JsonNode n) {
        Set<String> required = Set.of("id", "workspaceId", "recipientId", "key", "type", "severity", "title", "fromUserId", "rule", "evidence", "actions", "status", "createdAt");
        if (!containsOnly(n, required, Set.of("file", "branch", "myRunId", "otherRunId"))) return false;
        for (String name : Set.of("id", "workspaceId", "recipientId", "key", "fromUserId")) if (!id(n.get(name))) return false;
        for (String name : Set.of("file", "branch", "myRunId", "otherRunId")) if (n.has(name) && !n.get(name).isString()) return false;
        if (!value(n.get("type"), "db", "dep", "env", "sim") || !value(n.get("severity"), "high", "medium", "info") || !n.get("title").isString() || !n.get("rule").isString() || !value(n.get("status"), "new", "dismissed", "notified", "handled") || !date(n.get("createdAt")) || !n.get("evidence").isArray() || n.get("evidence").isEmpty() || !n.get("actions").isArray()) return false;
        for (JsonNode item : n.get("evidence")) if (!uuid(item)) return false;
        for (JsonNode item : n.get("actions")) if (!value(item, "notify", "evidence", "restart", "peek", "dismiss")) return false;
        return true;
    }
    private static boolean hello(JsonNode n) {
        if (!fields(n, "t", "rid", "serverTime", "subscriptions") || !id(n.get("rid")) || !date(n.get("serverTime")) || !n.get("subscriptions").isArray()) return false;
        for (JsonNode sub : n.get("subscriptions")) if (!fields(sub, "workspaceId", "status") || !id(sub.get("workspaceId")) || !value(sub.get("status"), "subscribed", "recovery_required", "forbidden", "not_found")) return false;
        return true;
    }
    private static boolean state(JsonNode n) {
        if (!fields(n, "t", "workspaceId", "stateRevision", "resources") || !id(n.get("workspaceId")) || !unsigned(n.get("stateRevision")) || !n.get("resources").isArray()) return false;
        for (JsonNode item : n.get("resources")) if (!value(item, "config", "members", "alerts")) return false;
        return true;
    }
}
