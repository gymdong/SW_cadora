package com.cadora.server.protocol;

import tools.jackson.databind.JsonNode;

/** JSON 숫자로 변환하지 않고 정규 10진 문자열과 signed BIGINT 범위를 검사한다. */
public final class SequenceValidator {
    private static final String MAX = "9223372036854775807";
    private SequenceValidator() {}
    public static boolean valid(JsonNode value) {
        if (value == null || !value.isString()) return false;
        String text = value.asString();
        return text.matches("0|[1-9][0-9]*") &&
            (text.length() < MAX.length() || (text.length() == MAX.length() && text.compareTo(MAX) <= 0));
    }
}
