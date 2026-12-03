package com.cadora.server;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ReadListener;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletInputStream;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletRequestWrapper;
import jakarta.servlet.http.HttpServletResponse;
import com.cadora.server.auth.DevLoginPolicy;
import java.io.ByteArrayInputStream;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import org.springframework.stereotype.Component;
import org.springframework.core.env.Environment;
import org.springframework.web.filter.OncePerRequestFilter;

@Component
public class JsonBodyLimitFilter extends OncePerRequestFilter {
    private static final int MAX = 1024 * 1024;
    private final Environment environment;
    public JsonBodyLimitFilter(Environment environment) { this.environment=environment; }
    @Override protected void doFilterInternal(HttpServletRequest request,HttpServletResponse response,FilterChain chain) throws ServletException,IOException {
        if(request.getRequestURI().equals(request.getContextPath()+"/v1/auth/dev-login") && request.getMethod().equals("POST")
            && !DevLoginPolicy.enabled(environment,environment.getProperty("cadora.auth.dev-login-enabled",Boolean.class,false))) {
            response.setStatus(404);response.setContentType("application/json");response.setCharacterEncoding("UTF-8");
            response.getWriter().write("{\"error\":{\"code\":\"not_found\",\"message\":\"not_found\"}}");return;
        }
        String contentType=request.getContentType();
        if(!request.getRequestURI().startsWith("/v1/") || contentType==null || !contentType.toLowerCase(java.util.Locale.ROOT).startsWith("application/json")) {chain.doFilter(request,response);return;}
        byte[] body=request.getInputStream().readNBytes(MAX+1);
        if(body.length>MAX) {
            response.setStatus(413);response.setContentType("application/json");response.setCharacterEncoding("UTF-8");
            response.getWriter().write("{\"error\":{\"code\":\"payload_too_large\",\"message\":\"payload_too_large\"}}");return;
        }
        chain.doFilter(new HttpServletRequestWrapper(request) {
            @Override public ServletInputStream getInputStream() {
                ByteArrayInputStream stream=new ByteArrayInputStream(body);
                return new ServletInputStream() {
                    @Override public int read(){return stream.read();}
                    @Override public boolean isFinished(){return stream.available()==0;}
                    @Override public boolean isReady(){return true;}
                    @Override public void setReadListener(ReadListener listener){throw new UnsupportedOperationException();}
                };
            }
            @Override public BufferedReader getReader(){return new BufferedReader(new InputStreamReader(getInputStream(),StandardCharsets.UTF_8));}
        },response);
    }
}
