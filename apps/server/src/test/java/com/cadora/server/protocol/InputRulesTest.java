package com.cadora.server.protocol;

import static org.assertj.core.api.Assertions.assertThat;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class InputRulesTest {
    @Test
    void agreesWithSharedCases() {
        JsonNode cases = new JsonMapper().readTree(Path.of("../../packages/protocol/fixtures/inputs.json").toFile());
        for (JsonNode item : cases) {
            String kind = item.get("kind").asString();
            Object actual = switch (kind) {
                case "name" -> InputRules.text(item.get("value").asString(), 100);
                case "eventLimit" -> InputRules.limit(item.get("value").asString(), 100, 500);
                case "configLimit" -> InputRules.limit(item.get("value").asString(), 20, 100);
                default -> throw new IllegalArgumentException("unknown case");
            };
            assertThat(actual != null).as(kind).isEqualTo(item.get("valid").asBoolean());
            if (actual instanceof String text) assertThat(text).isEqualTo(item.get("normalized").asString());
            if (actual instanceof Integer number) assertThat(number).isEqualTo(item.get("normalized").asInt());
        }
    }
}
