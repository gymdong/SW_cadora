package com.cadora.server.protocol;

import java.util.HashSet;
import java.util.Set;
import tools.jackson.databind.JsonNode;

/** 인증·토큰 소유권은 다루지 않는 WebSocket 수신 메시지 형태 검사. */
public final class ClientWsValidator {
    private ClientWsValidator() {}
    private static boolean id(JsonNode n) { return n != null && n.isString() && !n.asString().isEmpty(); }
    private static boolean fields(JsonNode n, String... names) { return n != null && n.isObject() && new HashSet<>(n.propertyNames()).equals(Set.of(names)); }
    private static boolean unsigned(JsonNode n) { return id(n) && n.asString().matches("0|[1-9][0-9]*"); }
    public static boolean valid(JsonNode message) {
        if (message == null || !message.isObject() || !id(message.get("t")) || !id(message.get("rid"))) return false;
        return switch (message.get("t").asString()) {
            case "hello" -> hello(message);
            case "snapshot.subscribe" -> fields(message, "t", "rid", "workspaceId") && id(message.get("workspaceId"));
            case "snapshot.apply" -> fields(message, "t", "rid", "workspaceId", "snapshotToken", "snapshotSeq", "stateRevision") && id(message.get("workspaceId")) && id(message.get("snapshotToken")) && SequenceValidator.valid(message.get("snapshotSeq")) && unsigned(message.get("stateRevision"));
            case "event.publish" -> fields(message, "t", "rid", "event") && TeamEventValidator.valid(message.get("event"));
            case "ping" -> fields(message, "t", "rid");
            case "presence.update" -> fields(message, "t", "rid", "workspaceId", "state") && id(message.get("workspaceId")) && id(message.get("state")) && Set.of("active", "background", "sleep", "elsewhere", "offline").contains(message.get("state").asString());
            default -> false;
        };
    }
    private static boolean hello(JsonNode n) {
        if (!fields(n, "t", "rid", "client", "workspaces")) return false;
        JsonNode client = n.get("client"), workspaces = n.get("workspaces");
        if (!fields(client, "app", "version", "os") || !id(client.get("app")) || !client.get("app").asString().equals("desktop") || !id(client.get("version")) || !id(client.get("os")) || !workspaces.isArray() || workspaces.size() > 50) return false;
        Set<String> seen = new HashSet<>();
        for (JsonNode item : workspaces) if (!fields(item, "id", "afterSeq") || !id(item.get("id")) || !seen.add(item.get("id").asString()) || !SequenceValidator.valid(item.get("afterSeq"))) return false;
        return true;
    }
}
