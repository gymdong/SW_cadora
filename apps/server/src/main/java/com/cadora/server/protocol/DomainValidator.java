package com.cadora.server.protocol;

import java.util.HashSet;
import java.util.Set;
import tools.jackson.databind.JsonNode;

/** 공통 REST 응답 DTO의 기본 형태 검증. 업무 권한과 소유권 검사는 별도 단계다. */
public final class DomainValidator {
    private DomainValidator() {}
    private static boolean fields(JsonNode n, String... names) { return n != null && n.isObject() && new HashSet<>(n.propertyNames()).equals(Set.of(names)); }
    private static boolean string(JsonNode n) { return n != null && n.isString(); }
    private static boolean id(JsonNode n) { return string(n) && !n.asString().isEmpty(); }
    private static boolean nullableString(JsonNode n) { return n != null && (n.isNull() || n.isString()); }
    private static boolean nonnegative(JsonNode n) { return n != null && n.isNumber() && Double.isFinite(n.asDouble()) && n.asDouble() >= 0 && n.asDouble() <= 9007199254740991D && Math.rint(n.asDouble()) == n.asDouble(); }
    private static boolean oneOf(JsonNode n, String... options) { return string(n) && Set.of(options).contains(n.asString()); }
    public static boolean user(JsonNode n) {
        return fields(n, "id", "displayName", "avatarUrl") && id(n.get("id")) && string(n.get("displayName")) && nullableString(n.get("avatarUrl"));
    }
    public static boolean workspace(JsonNode n) {
        return fields(n, "id", "name", "type", "configVersion", "discordUrl") && id(n.get("id")) && string(n.get("name")) && oneOf(n.get("type"), "DEV_TEAM", "ASSIGNMENT", "CONTEST", "CUSTOM") && nonnegative(n.get("configVersion")) && nullableString(n.get("discordUrl"));
    }
    public static boolean member(JsonNode n) {
        return fields(n, "userId", "displayName", "role", "appliedVersion", "onboarding", "online") && id(n.get("userId")) && string(n.get("displayName")) && oneOf(n.get("role"), "LEADER", "MEMBER", "VIEWER") && nonnegative(n.get("appliedVersion")) && onboarding(n.get("onboarding")) && n.get("online").isBoolean();
    }
    private static boolean onboarding(JsonNode n) {
        if (n == null) return false;
        if (n.isNull()) return true;
        if (!fields(n, "steps", "services") || !n.get("steps").isArray() || !n.get("services").isArray()) return false;
        for (JsonNode step : n.get("steps")) {
            if (!(fields(step, "id", "status") || fields(step, "id", "status", "detail")) || !oneOf(step.get("id"), "clone", "install", "secrets", "services", "server") || !oneOf(step.get("status"), "pending", "running", "done", "failed", "skipped") || (step.has("detail") && !string(step.get("detail")))) return false;
        }
        for (JsonNode service : n.get("services")) if (!fields(service, "id", "done") || !string(service.get("id")) || !service.get("done").isBoolean()) return false;
        return true;
    }
}
