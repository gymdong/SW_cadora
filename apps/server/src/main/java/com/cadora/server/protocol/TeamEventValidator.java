package com.cadora.server.protocol;

import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;
import com.cadora.server.rules.FileClassifier;
import tools.jackson.databind.JsonNode;

/** 공통 이벤트의 형태 검사. 인증과 소유권·민감정보 검사는 별도 단계에서 수행한다. */
public final class TeamEventValidator {
    private static final Pattern UUID4 = Pattern.compile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$");
    private static final Set<String> COMMON = Set.of("id", "v", "workspaceId", "userId", "at", "type");
    private TeamEventValidator() {}
    private static boolean string(JsonNode node) { return node != null && node.isString(); }
    private static boolean identifier(JsonNode node) { return string(node) && !node.asString().isEmpty(); }
    private static boolean uuid(JsonNode node) { return string(node) && UUID4.matcher(node.asString()).matches(); }
    private static boolean nullableString(JsonNode node) { return node != null && (node.isNull() || node.isString()); }
    private static boolean oneOf(JsonNode node, String... values) { return string(node) && Set.of(values).contains(node.asString()); }
    private static boolean fields(JsonNode node, String... names) {
        Set<String> keys = new HashSet<>(COMMON);
        keys.addAll(List.of(names));
        Set<String> actual = new HashSet<>();
        actual.addAll(node.propertyNames());
        return keys.equals(actual);
    }
    private static boolean date(JsonNode node) {
        if (!string(node)) return false;
        try { OffsetDateTime.parse(node.asString()); return true; } catch (DateTimeParseException ex) { return false; }
    }
    private static boolean path(JsonNode node) {
        if (!identifier(node)) return false;
        String p = node.asString();
        return FileClassifier.classify(p).excluded() == null;
    }
    public static boolean valid(JsonNode node) {
        if (node == null || !node.isObject() || !uuid(node.get("id")) || node.get("v") == null || !node.get("v").isIntegralNumber() || !node.get("v").toString().equals("1") ||
            !identifier(node.get("workspaceId")) || !identifier(node.get("userId")) || !date(node.get("at")) || !string(node.get("type"))) return false;
        return switch (node.get("type").asString()) {
            case "agent_run" -> fields(node, "agentRunId", "tool", "taskTitle", "branch", "status", "observe") && uuid(node.get("agentRunId")) &&
                oneOf(node.get("tool"), "claude-code", "codex", "other") && nullableString(node.get("taskTitle")) && string(node.get("branch")) &&
                oneOf(node.get("status"), "running", "stopped", "exited", "error") && oneOf(node.get("observe"), "hooks", "herdr", "process");
            case "agent_status" -> fields(node, "agentRunId", "status", "source") && uuid(node.get("agentRunId")) &&
                oneOf(node.get("status"), "working", "waiting", "idle", "done", "unknown") && oneOf(node.get("source"), "herdr", "hook", "process");
            case "agent_activity" -> fields(node, "agentRunId", "activity") && uuid(node.get("agentRunId")) && oneOf(node.get("activity"), "user_input", "tool_use", "turn_end");
            case "file_change" -> fields(node, "agentRunId", "tool", "taskTitle", "branch", "relativePath", "changeType", "category", "source") &&
                (node.get("agentRunId").isNull() || uuid(node.get("agentRunId"))) && (node.get("tool").isNull() || oneOf(node.get("tool"), "claude-code", "codex", "other")) &&
                nullableString(node.get("taskTitle")) && string(node.get("branch")) && path(node.get("relativePath")) &&
                oneOf(node.get("changeType"), "added", "modified", "deleted") && oneOf(node.get("category"), "db-schema", "dependency", "infra", "test", "api", "ui", "docs", "code") &&
                FileClassifier.classify(node.get("relativePath").asString()).category().equals(node.get("category").asString()) &&
                oneOf(node.get("source"), "hook:PostToolUse", "watcher", "git");
            default -> false;
        };
    }
}
