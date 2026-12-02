package com.cadora.server.rules;

import static org.assertj.core.api.Assertions.assertThat;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class FileClassifierTest {
    @Test
    void agreesWithSharedCases() {
        JsonNode cases = new JsonMapper().readTree(Path.of("../../packages/core/fixtures/classify.json").toFile());
        for (JsonNode item : cases) {
            FileClassifier.Result result = FileClassifier.classify(item.get("path").asString());
            if (item.has("category")) assertThat(result.category()).as(item.get("path").asString()).isEqualTo(item.get("category").asString());
            else assertThat(result.excluded()).as(item.get("path").asString()).isEqualTo(item.get("excluded").asString());
        }
    }
}
