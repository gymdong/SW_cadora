package com.cadora.server.auth;

import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;

public final class DevLoginPolicy {
    private DevLoginPolicy() {}
    public static boolean enabled(Environment environment,boolean requested) {
        return requested && !"production".equalsIgnoreCase(environment.getProperty("NODE_ENV", ""))
            && !environment.acceptsProfiles(Profiles.of("production"));
    }
}
