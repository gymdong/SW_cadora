package com.cadora.server.protocol;

import static org.assertj.core.api.Assertions.assertThat;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class ClientWsValidatorTest {
    @Test
    void agreesWithSharedCases() {
        JsonNode cases = new JsonMapper().readTree(Path.of("../../packages/protocol/fixtures/ws.json").toFile());
        for (JsonNode item : cases) assertThat(ClientWsValidator.valid(item.get("message"))).as(item.get("name").asString()).isEqualTo(item.get("valid").asBoolean());
    }
}
