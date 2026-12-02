package com.cadora.server.rules;

import java.util.List;
import java.util.regex.Pattern;
import tools.jackson.databind.json.JsonMapper;

/** API의 금지 항목 검사는 원문을 기록하거나 결과에 포함하지 않는다. */
public final class PrivacyCheck {
    private static final JsonMapper MAPPER = new JsonMapper();
    private static final Pattern CODE = Pattern.compile("\"(old_string|new_string|content|diff|code|patch)\":");
    private static final Pattern PROMPT = Pattern.compile("\"prompt\":");
    private static final Pattern ABSOLUTE_PATH = Pattern.compile("(?:^|[^A-Za-z0-9+.-])[A-Za-z]:(\\\\\\\\|/)|/Users/|/home/");
    private static final Pattern SECRET = Pattern.compile("\\bsk-[A-Za-z0-9_-]{8,}|\\bghp_[A-Za-z0-9]{10,}|://[^:\\s/@\"]+:[^@\\s\"]+@");
    private static final Pattern COOKIE = Pattern.compile("cookie", Pattern.CASE_INSENSITIVE);
    private static final Pattern EMAIL = Pattern.compile("[\\w.+-]+@[\\w-]+\\.[a-z]{2,}", Pattern.CASE_INSENSITIVE);

    private PrivacyCheck() {}

    public record Result(String label, boolean ok) {}

    public static List<Result> check(Object payload) {
        String value = MAPPER.writeValueAsString(payload == null ? java.util.Map.of() : payload);
        return List.of(
            new Result("코드 본문", !CODE.matcher(value).find()),
            new Result("프롬프트 원문", !PROMPT.matcher(value).find()),
            new Result("OS 절대경로", !ABSOLUTE_PATH.matcher(value).find()),
            new Result("토큰 · 비밀값", !SECRET.matcher(value).find()),
            new Result("쿠키 · 이메일", !COOKIE.matcher(value).find() && !EMAIL.matcher(value).find())
        );
    }
}
