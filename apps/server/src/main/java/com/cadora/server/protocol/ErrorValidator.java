package com.cadora.server.protocol;

import tools.jackson.databind.JsonNode;

/** 응답의 예상치 못한 속성은 Zod 기본 동작과 같이 허용한다. */
public final class ErrorValidator {
    private ErrorValidator() {}
    public static boolean valid(JsonNode value) {
        if (value == null || !value.isObject()) return false;
        JsonNode error = value.get("error");
        if (error == null || !error.isObject()) return false;
        JsonNode code = error.get("code"), message = error.get("message"), details = error.get("details");
        return code != null && code.isString() && !code.asString().isEmpty() && message != null && message.isString() && (details == null || details.isObject());
    }
}
