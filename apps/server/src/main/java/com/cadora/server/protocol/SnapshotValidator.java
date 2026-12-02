package com.cadora.server.protocol;

import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/** 복구 스냅샷은 활동과 경고 접근이 허용된 멤버에게만 사용한다. */
public final class SnapshotValidator {
    private static final Pattern UUID4 = Pattern.compile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$");
    private SnapshotValidator() {}
    private static boolean fields(JsonNode n, String... keys) { return n != null && n.isObject() && new HashSet<>(n.propertyNames()).equals(Set.of(keys)); }
    private static boolean string(JsonNode n) { return n != null && n.isString(); }
    private static boolean id(JsonNode n) { return string(n) && !n.asString().isEmpty(); }
    private static boolean oneOf(JsonNode n, String... values) { return string(n) && Set.of(values).contains(n.asString()); }
    private static boolean date(JsonNode n) { try { if (!string(n)) return false; OffsetDateTime.parse(n.asString()); return true; } catch (DateTimeParseException ex) { return false; } }
    private static boolean positive(JsonNode n) { return n != null && n.isNumber() && Double.isFinite(n.asDouble()) && n.asDouble() >= 1 && n.asDouble() <= 9007199254740991D && Math.rint(n.asDouble()) == n.asDouble(); }
    private static boolean run(JsonNode n) {
        return fields(n, "id", "workspaceId", "userId", "tool", "taskTitle", "branch", "runStatus", "agentStatus", "observe", "lastActivityAt") && id(n.get("id")) && UUID4.matcher(n.get("id").asString()).matches() && id(n.get("workspaceId")) && id(n.get("userId")) && oneOf(n.get("tool"), "claude-code", "codex", "other") && (n.get("taskTitle").isNull() || string(n.get("taskTitle"))) && string(n.get("branch")) && oneOf(n.get("runStatus"), "running", "stopped", "exited", "error") && oneOf(n.get("agentStatus"), "working", "waiting", "idle", "done", "unknown") && oneOf(n.get("observe"), "hooks", "herdr", "process") && (n.get("lastActivityAt").isNull() || date(n.get("lastActivityAt")));
    }
    private static boolean config(JsonNode n) {
        return n != null && (n.isNull() || (fields(n, "version", "config", "authorId", "createdAt") && positive(n.get("version")) && ConfigValidator.shared(n.get("config")) && id(n.get("authorId")) && date(n.get("createdAt"))));
    }
    public static boolean valid(JsonNode n) {
        if (!fields(n, "workspaceId", "snapshotSeq", "stateRevision", "config", "members", "activeRuns", "alerts", "generatedAt") || !id(n.get("workspaceId")) || !SequenceValidator.valid(n.get("snapshotSeq")) || !string(n.get("stateRevision")) || !n.get("stateRevision").asString().matches("0|[1-9][0-9]*") || !config(n.get("config")) || !n.get("members").isArray() || !n.get("activeRuns").isArray() || !n.get("alerts").isArray() || !date(n.get("generatedAt"))) return false;
        for (JsonNode item : n.get("members")) if (!DomainValidator.member(item)) return false;
        for (JsonNode item : n.get("activeRuns")) if (!run(item)) return false;
        for (JsonNode item : n.get("alerts")) if (!ServerWsValidator.alert(item)) return false;
        return true;
    }
}
