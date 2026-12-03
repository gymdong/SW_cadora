package com.cadora.server.protocol;

import java.time.DateTimeException;
import java.time.LocalDate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/** Zod의 ISO 날짜·시각 문자열과 같은 필드·오프셋 형태를 검증한다. */
final class IsoDateTime {
    private static final Pattern FORMAT = Pattern.compile("^(\\d{4})-(\\d{2})-(\\d{2})T([01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|[+-](?:[01]\\d|2[0-3]):[0-5]\\d)$");
    private IsoDateTime() {}
    static boolean valid(JsonNode value) {
        if (value == null || !value.isString()) return false;
        Matcher match = FORMAT.matcher(value.asString());
        if (!match.matches()) return false;
        try {
            LocalDate.of(Integer.parseInt(match.group(1)), Integer.parseInt(match.group(2)), Integer.parseInt(match.group(3)));
            return true;
        } catch (DateTimeException ex) { return false; }
    }
}
