package com.cadora.server;

import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.ErrorResponse;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

/** 모든 오류를 §0·§7.1의 { error: { code, message } } 형식으로 돌려준다. 요청 원문과 내부 메시지는 담지 않는다. */
@RestControllerAdvice
public class ApiErrors {
    private static final Logger log = LoggerFactory.getLogger(ApiErrors.class);

    @ExceptionHandler({HttpMessageNotReadableException.class, MethodArgumentTypeMismatchException.class, MissingServletRequestParameterException.class})
    ResponseEntity<?> invalidRequest(Exception ignored) {
        return body(HttpStatus.BAD_REQUEST.value());
    }

    /** 405·415·없는 경로 등 Spring 표준 오류는 상태 코드를 유지하고, 그 밖의 예외는 500 internal_error로 감춘다. */
    @ExceptionHandler(Exception.class)
    ResponseEntity<?> other(Exception e) {
        int status = e instanceof ErrorResponse standard ? standard.getStatusCode().value() : 500;
        if (status >= 500) log.error("처리하지 못한 서버 오류", e);
        return body(status);
    }

    public static ResponseEntity<?> body(int status) {
        String code = code(status);
        return ResponseEntity.status(status).body(Map.of("error", Map.of("code", code, "message", code)));
    }

    static String code(int status) {
        return switch (status) {
            case 400 -> "invalid_request";
            case 401 -> "unauthenticated";
            case 403 -> "forbidden";
            case 404 -> "not_found";
            case 405 -> "method_not_allowed";
            case 406 -> "not_acceptable";
            case 413 -> "payload_too_large";
            case 415 -> "unsupported_media_type";
            case 429 -> "rate_limited";
            default -> status >= 500 ? "internal_error" : "invalid_request";
        };
    }
}
