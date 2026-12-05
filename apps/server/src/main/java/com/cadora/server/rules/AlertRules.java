package com.cadora.server.rules;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** 순수 수신자별 경고 판정. 권한 확인, 데이터 저장 및 전송은 호출자가 맡는다. */
public final class AlertRules {
    private AlertRules() {}
    public record Run(String id, String userId, boolean active, String title, String startEventId) {}
    public record File(String id, String userId, String runId, String relativePath, String category, String branch) {}
    public record Input(String viewerId, String baseBranch, List<Run> runs, List<File> files) {}
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record Alert(String key, String type, String severity, String title, String rule, String fromUserId, String file, String branch, String myRunId, String otherRunId, List<String> evidence, List<String> actions) {}
    private record RunOwner(String runId, String userId) {}
    private static boolean shared(String category) { return Set.of("db-schema", "dependency", "infra").contains(category); }
    private static String dir(String path) {
        String[] parts = path.split("/");
        return parts.length >= 3 ? parts[0] + "/" + parts[1] + "/" : parts.length == 2 ? parts[0] + "/" : "./";
    }
    private static void add(Map<String, Alert> result, Map<String, Set<String>> evidenceByKey, Alert alert) {
        Alert prev = result.get(alert.key());
        if (prev == null) result.put(alert.key(), alert);
        else {
            Set<String> seen = evidenceByKey.computeIfAbsent(alert.key(), ignored -> new HashSet<>(prev.evidence()));
            for (String id : alert.evidence()) if (seen.add(id)) prev.evidence().add(id);
        }
    }
    public static List<Alert> compute(Input input) {
        Map<String, Alert> results = new LinkedHashMap<>();
        Map<String, Set<String>> evidenceByKey = new HashMap<>();
        List<Run> mine = input.runs().stream().filter(r -> r.userId().equals(input.viewerId()) && r.active()).toList();
        for (File f : input.files()) {
            if (f.userId().equals(input.viewerId())) continue;
            if (f.category().equals("db-schema") && !f.branch().equals(input.baseBranch()) && !mine.isEmpty())
                add(results, evidenceByKey, new Alert("db|" + f.userId() + "|" + f.relativePath(), "db", "high", "DB 스키마 충돌 가능", "공유 자원(DB 스키마) 파일이 다른 팀원 브랜치에서 변경됨 + 내 에이전트 실행 중", f.userId(), f.relativePath(), f.branch(), null, null, new ArrayList<>(List.of(f.id())), List.of("notify", "evidence", "dismiss")));
            if (f.category().equals("dependency") && !f.branch().equals(input.baseBranch()) && !mine.isEmpty())
                add(results, evidenceByKey, new Alert("dep|" + f.userId() + "|" + f.relativePath(), "dep", "medium", "의존성 변경", "의존성 설정 파일이 다른 팀원 브랜치에서 변경됨", f.userId(), f.relativePath(), f.branch(), null, null, new ArrayList<>(List.of(f.id())), List.of("notify", "evidence", "dismiss")));
            if (f.category().equals("infra"))
                add(results, evidenceByKey, new Alert("env|" + f.relativePath() + "|" + f.branch(), "env", "info", "환경 변경", f.branch().equals(input.baseBranch()) ? "인프라 파일이 기준 브랜치에 반영됨 → 로컬 서버 재시작 확인" : "인프라 파일이 다른 브랜치에서 변경 중", f.userId(), f.relativePath(), f.branch(), null, null, new ArrayList<>(List.of(f.id())), f.branch().equals(input.baseBranch()) ? List.of("restart", "evidence", "dismiss") : List.of("evidence", "dismiss")));
        }
        Map<RunOwner, List<File>> filesByRun = new HashMap<>();
        Map<RunOwner, Set<String>> dirsByRun = new HashMap<>();
        for (File file : input.files()) {
            if (!shared(file.category())) {
                RunOwner owner = new RunOwner(file.runId(), file.userId());
                filesByRun.computeIfAbsent(owner, ignored -> new ArrayList<>()).add(file);
                dirsByRun.computeIfAbsent(owner, ignored -> new LinkedHashSet<>()).add(dir(file.relativePath()));
            }
        }
        for (Run my : mine) {
            RunOwner myOwner = new RunOwner(my.id(), my.userId());
            List<File> myFiles = filesByRun.getOrDefault(myOwner, List.of());
            Set<String> myDirs = dirsByRun.getOrDefault(myOwner, Set.of());
            for (Run other : input.runs()) {
                if (other.userId().equals(input.viewerId()) || !other.active()) continue;
                RunOwner otherOwner = new RunOwner(other.id(), other.userId());
                List<File> theirFiles = filesByRun.getOrDefault(otherOwner, List.of());
                Set<String> overlap = new LinkedHashSet<>(dirsByRun.getOrDefault(otherOwner, Set.of()));
                overlap.retainAll(myDirs);
                double similarity = my.title() != null && other.title() != null ? TitleSimilarity.score(my.title(), other.title()) : 0;
                boolean similar = similarity >= 0.25;
                if (!similar && overlap.isEmpty()) continue;
                Set<String> evidence = new LinkedHashSet<>();
                if (my.startEventId() != null && !my.startEventId().isEmpty()) evidence.add(my.startEventId());
                if (other.startEventId() != null && !other.startEventId().isEmpty()) evidence.add(other.startEventId());
                for (File f : myFiles) if (overlap.contains(dir(f.relativePath()))) evidence.add(f.id());
                for (File f : theirFiles) if (overlap.contains(dir(f.relativePath()))) evidence.add(f.id());
                if (evidence.isEmpty()) continue;
                List<String> reasons = new ArrayList<>();
                if (similar) reasons.add("작업 제목 유사도 " + Math.round(similarity * 100) + "%");
                if (!overlap.isEmpty()) reasons.add("같은 폴더 수정: " + String.join(", ", overlap));
                add(results, evidenceByKey, new Alert("sim|" + my.id() + "|" + other.id(), "sim", "medium", "비슷한 작업", String.join(" · ", reasons), other.userId(), null, null, my.id(), other.id(), new ArrayList<>(evidence), List.of("peek", "dismiss")));
            }
        }
        return results.values().stream().sorted((a, b) -> Integer.compare(priority(a.type()), priority(b.type()))).toList();
    }
    private static int priority(String type) { return type.equals("db") ? 0 : type.equals("env") ? 2 : 1; }
}
