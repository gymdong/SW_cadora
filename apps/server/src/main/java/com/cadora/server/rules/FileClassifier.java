package com.cadora.server.rules;

import java.util.List;
import java.util.regex.Pattern;

/** 팀 이벤트에 사용되는 프로젝트 상대경로의 분류와 제외 규칙. */
public final class FileClassifier {
    private static final int CI = Pattern.CASE_INSENSITIVE;
    private static final Pattern IGNORED = Pattern.compile("(^|/)(node_modules|\\.git|dist|build|out|release|coverage|\\.next)/", CI);
    private static final List<Pattern> SENSITIVE = List.of(
        Pattern.compile("(^|/)\\.env$", CI), Pattern.compile("(^|/)\\.env\\.(?!example$)[^/]+$", CI),
        Pattern.compile("\\.(pem|key|p12|pfx)$", CI), Pattern.compile("(^|/)id_(rsa|ed25519)", CI),
        Pattern.compile("(^|/)secrets?/", CI), Pattern.compile("(^|/)credentials", CI)
    );
    private record Rule(String category, Pattern pattern) {}
    private static Rule rule(String category, String expression) { return new Rule(category, Pattern.compile(expression)); }
    private static final List<Rule> RULES = List.of(
        rule("db-schema", "(^|/)schema\\.prisma$|(^|/)migrations?/|\\.sql$"),
        rule("dependency", "(^|/)(package\\.json|package-lock\\.json|pnpm-lock\\.yaml|yarn\\.lock|requirements\\.txt|pyproject\\.toml)$"),
        rule("infra", "(^|/)(docker-compose(\\.[\\w-]+)?\\.ya?ml|compose\\.ya?ml|Dockerfile)$|^(infra|deploy)/|(^|/)\\.env\\.example$|^\\.github/workflows/"),
        rule("test", "\\.(test|spec)\\.[cm]?[jt]sx?$|^(tests?|__tests__)/"),
        rule("api", "^src/(api|auth|routes|server|services|mail)/"),
        rule("ui", "^src/(pages|components|app|styles|ui)/|\\.(tsx|jsx|css|scss)$"),
        // .txt는 문서로 보되 CMake 빌드 파일(CMakeLists.txt)은 코드로 남긴다.
        rule("docs", "\\.(md|mdx)$|^docs/|(?<!(^|/)CMakeLists)\\.txt$")
    );
    private FileClassifier() {}
    public record Result(String category, String excluded) {}
    public static Result classify(String path) {
        if (path == null || path.isEmpty() || path.indexOf('\\') >= 0 || path.indexOf('\0') >= 0 || path.contains(":") || path.startsWith("/") ||
            List.of(path.split("/", -1)).stream().anyMatch(part -> part.isEmpty() || part.equals(".") || part.equals(".."))) return new Result(null, "outside");
        if (IGNORED.matcher(path).find()) return new Result(null, "ignored");
        if (SENSITIVE.stream().anyMatch(pattern -> pattern.matcher(path).find())) return new Result(null, "sensitive");
        for (Rule rule : RULES) if (rule.pattern().matcher(path).find()) return new Result(rule.category(), null);
        return new Result("code", null);
    }
}
