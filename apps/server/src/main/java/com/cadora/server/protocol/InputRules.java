package com.cadora.server.protocol;

/** 클라이언트와 같은 문자 수·목록 제한; null은 잘못된 값이다. */
public final class InputRules {
    private InputRules() {}
    private static boolean whitespace(int c) {
        return c == 0x09 || c == 0x0a || c == 0x0b || c == 0x0c || c == 0x0d || c == 0x20 || c == 0xa0 || c == 0x1680 ||
            (c >= 0x2000 && c <= 0x200a) || c == 0x2028 || c == 0x2029 || c == 0x202f || c == 0x205f || c == 0x3000 || c == 0xfeff;
    }
    public static String text(String value, int maxCodePoints) {
        if (value == null) return null;
        int start = 0, end = value.length();
        while (start < end && whitespace(value.codePointAt(start))) start += Character.charCount(value.codePointAt(start));
        while (end > start && whitespace(value.codePointBefore(end))) end -= Character.charCount(value.codePointBefore(end));
        String result = value.substring(start, end);
        int count = result.codePointCount(0, result.length());
        return count >= 1 && count <= maxCodePoints ? result : null;
    }
    public static Integer limit(String value, int defaultValue, int max) {
        if (value == null) return defaultValue;
        if (!value.matches("[0-9]+")) return null;
        String canonical = value.replaceFirst("^0+", "");
        if (canonical.isEmpty() || canonical.length() > Integer.toString(max).length()) return null;
        try {
            long parsed = Long.parseLong(canonical);
            return parsed >= 1 && parsed <= max ? (int) parsed : null;
        } catch (NumberFormatException ex) { return null; }
    }
}
