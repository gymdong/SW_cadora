package com.cadora.server.rules;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class TitleSimilarityTest {
    @Test
    void agreesWithSharedCases() {
        JsonNode cases = new JsonMapper().readTree(Path.of("../../packages/core/fixtures/title-similarity.json").toFile());
        for (JsonNode item : cases) {
            assertThat(TitleSimilarity.score(item.get("a").asString(), item.get("b").asString()))
                .isCloseTo(item.get("expected").asDouble(), within(1e-12));
        }
    }
}
