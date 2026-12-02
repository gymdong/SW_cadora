package com.cadora.server.rules;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class PrivacyCheckTest {
    @Test
    void agreesWithSharedCases() {
        JsonNode cases = new JsonMapper().readTree(Path.of("../../packages/core/fixtures/privacy.json").toFile());
        for (JsonNode testCase : cases) {
            List<String> expected = new ArrayList<>();
            testCase.get("rejected").forEach(item -> expected.add(item.asString()));
            List<String> actual = PrivacyCheck.check(testCase.get("payload")).stream()
                .filter(result -> !result.ok()).map(PrivacyCheck.Result::label).toList();
            assertThat(actual).as(testCase.get("name").asString()).isEqualTo(expected);
        }
    }
}
