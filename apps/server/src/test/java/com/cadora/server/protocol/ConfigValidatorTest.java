package com.cadora.server.protocol;

import static org.assertj.core.api.Assertions.assertThat;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class ConfigValidatorTest {
    @Test
    void agreesWithSharedCases() {
        JsonNode cases = new JsonMapper().readTree(Path.of("../../packages/protocol/fixtures/config.json").toFile());
        for (JsonNode item : cases) {
            boolean actual = item.get("kind").asString().equals("viewer") ? ConfigValidator.viewer(item.get("value")) : ConfigValidator.shared(item.get("value"));
            assertThat(actual).as(item.get("kind").asString()).isEqualTo(item.get("valid").asBoolean());
        }
    }
}
