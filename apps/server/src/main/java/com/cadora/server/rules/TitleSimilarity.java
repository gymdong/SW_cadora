package com.cadora.server.rules;

import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/** 프로토타입의 Jaccard 제목 유사도 규칙. */
public final class TitleSimilarity {
    private static final Set<String> STOPWORDS = Set.of("구현", "작업", "기능", "수정", "추가", "개발", "만들기", "처리", "및", "개선");
    // ECMAScript의 \s 집합을 사용해 TypeScript와 같은 제목을 토큰화한다.
    private static final Pattern DELIMITERS = Pattern.compile("[\\x{0009}-\\x{000D}\\x{0020}\\x{00A0}\\x{1680}\\x{2000}-\\x{200A}\\x{2028}\\x{2029}\\x{202F}\\x{205F}\\x{3000}\\x{FEFF}·,./\\-_()\\[\\]]+");
    private TitleSimilarity() {}

    public static double score(String first, String second) {
        Set<String> a = tokens(first);
        Set<String> b = tokens(second);
        if (a.isEmpty() || b.isEmpty()) return 0;
        Set<String> intersection = new HashSet<>(a);
        intersection.retainAll(b);
        return (double) intersection.size() / (a.size() + b.size() - intersection.size());
    }

    private static Set<String> tokens(String input) {
        Set<String> result = new HashSet<>();
        for (String word : DELIMITERS.split(input.toLowerCase(Locale.ROOT))) {
            if (word.isEmpty() || STOPWORDS.contains(word)) continue;
            if (word.matches("[a-z0-9]+") || word.length() == 1) result.add(word);
            else for (int i = 0; i < word.length() - 1; i++) result.add(word.substring(i, i + 2));
        }
        return result;
    }
}
