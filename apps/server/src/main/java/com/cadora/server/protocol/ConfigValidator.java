package com.cadora.server.protocol;

import java.util.HashSet;
import java.util.Set;
import tools.jackson.databind.JsonNode;

/** 팀 설정과 VIEWER 전용 응답의 필드 경계를 검증한다. */
public final class ConfigValidator {
    private ConfigValidator() {}
    private static boolean fields(JsonNode n, Set<String> required, Set<String> optional) {
        if (n == null || !n.isObject()) return false;
        Set<String> actual = new HashSet<>(n.propertyNames());
        if (!actual.containsAll(required)) return false;
        actual.removeAll(required); actual.removeAll(optional);
        return actual.isEmpty();
    }
    private static boolean strings(JsonNode n, String... names) { for (String key : names) if (n.get(key) == null || !n.get(key).isString()) return false; return true; }
    private static boolean safeUrl(JsonNode n) { return n != null && n.isString() && n.asString().length() <= 2048 && !n.asString().contains("\\") && !java.util.regex.Pattern.compile("[\\x00-\\x20\\x7f]").matcher(n.asString()).find() && !java.util.regex.Pattern.compile("^[A-Za-z][A-Za-z0-9+.-]*://[^/?#]*@").matcher(n.asString()).find(); }
    private static boolean repo(JsonNode n) { return n != null && (n.isNull() || (fields(n, Set.of("url", "baseBranch"), Set.of()) && strings(n, "url", "baseBranch") && safeUrl(n.get("url")))); }
    private static boolean links(JsonNode n, boolean service) {
        if (n == null || !n.isArray()) return false;
        Set<String> keys = service ? Set.of("id", "name", "url") : Set.of("id", "title", "url");
        Set<String> ids = new HashSet<>();
        for (JsonNode item : n) if (!fields(item, keys, Set.of()) || !(service ? strings(item, "id", "name", "url") : strings(item, "id", "title", "url")) || !safeUrl(item.get("url")) || !ids.add(item.get("id").asString())) return false;
        return true;
    }
    private static boolean common(JsonNode n) { return repo(n.get("repo")) && links(n.get("pinnedTabs"), false) && links(n.get("materials"), false) && links(n.get("services"), true); }
    public static boolean viewer(JsonNode n) { return fields(n, Set.of("repo", "pinnedTabs", "materials", "services"), Set.of()) && common(n); }
    public static boolean shared(JsonNode n) {
        if (!fields(n, Set.of("repo", "scripts", "pinnedTabs", "materials", "services", "aiRules", "secrets", "watch"), Set.of()) || !common(n) || !n.get("scripts").isArray() || !n.get("secrets").isArray()) return false;
        Set<String> scriptIds = new HashSet<>();
        for (JsonNode script : n.get("scripts")) {
            if (!fields(script, Set.of("id", "name", "command", "autoStart", "requiresApproval"), Set.of("port", "host")) || !strings(script, "id", "name", "command") || !scriptIds.add(script.get("id").asString()) || !script.get("autoStart").isBoolean() || !script.get("requiresApproval").isBoolean() || (script.has("host") && !script.get("host").isString()) || (script.has("port") && !integer(script.get("port")))) return false;
        }
        JsonNode ai = n.get("aiRules");
        if (!(ai.isNull() || (fields(ai, Set.of("path", "content"), Set.of()) && strings(ai, "path", "content")))) return false;
        Set<String> secretNames = new HashSet<>();
        for (JsonNode secret : n.get("secrets")) if (!fields(secret, Set.of("name"), Set.of()) || !strings(secret, "name") || !secretNames.add(secret.get("name").asString())) return false;
        JsonNode watch = n.get("watch");
        if (!fields(watch, Set.of("extraIgnore"), Set.of()) || !watch.get("extraIgnore").isArray()) return false;
        for (JsonNode item : watch.get("extraIgnore")) if (!item.isString()) return false;
        return true;
    }
    private static boolean integer(JsonNode n) { return n != null && n.isNumber() && Double.isFinite(n.asDouble()) && Math.abs(n.asDouble()) <= 9007199254740991D && Math.rint(n.asDouble()) == n.asDouble(); }
}
