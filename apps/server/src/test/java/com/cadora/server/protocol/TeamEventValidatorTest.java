package com.cadora.server.protocol;

import static org.assertj.core.api.Assertions.assertThat;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class TeamEventValidatorTest {
    @Test
    void agreesWithSharedCases() {
        JsonNode cases = new JsonMapper().readTree(Path.of("../../packages/protocol/fixtures/team-events.json").toFile());
        for (JsonNode item : cases) assertThat(TeamEventValidator.valid(item.get("event"))).as(item.get("name").asString()).isEqualTo(item.get("valid").asBoolean());
    }
}
