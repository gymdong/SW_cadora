package com.cadora.server.rules;

import static org.assertj.core.api.Assertions.assertThat;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class AlertRulesTest {
    @Test
    void agreesWithSharedCases() {
        JsonMapper mapper = new JsonMapper();
        JsonNode cases = mapper.readTree(Path.of("../../packages/core/fixtures/alerts.json").toFile());
        for (JsonNode item : cases) {
            var input = mapper.treeToValue(item.get("input"), AlertRules.Input.class);
            JsonNode actual = mapper.valueToTree(AlertRules.compute(input));
            assertThat(actual).as(item.get("name").asString()).isEqualTo(item.get("expected"));
        }
    }
}
