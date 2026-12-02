package com.cadora.server;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import org.junit.jupiter.api.Test;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.core.io.ClassPathResource;

class ApplicationConfigurationTest {
    @Test
    void schemaIsValidatedAndOpenSessionInViewIsDisabled() throws IOException {
        var properties = new YamlPropertySourceLoader().load("application", new ClassPathResource("application.yml")).getFirst();
        assertThat(properties.getProperty("spring.jpa.hibernate.ddl-auto")).isEqualTo("validate");
        assertThat(properties.getProperty("spring.jpa.open-in-view")).isEqualTo(false);
    }
}
