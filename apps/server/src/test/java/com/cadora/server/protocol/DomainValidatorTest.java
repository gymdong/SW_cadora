package com.cadora.server.protocol;

import static org.assertj.core.api.Assertions.assertThat;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class DomainValidatorTest {
    @Test
    void agreesWithSharedCases() {
        JsonNode cases = new JsonMapper().readTree(Path.of("../../packages/protocol/fixtures/domain.json").toFile());
        for (JsonNode item : cases) {
            boolean actual = switch (item.get("kind").asString()) {
                case "user" -> DomainValidator.user(item.get("value"));
                case "workspace" -> DomainValidator.workspace(item.get("value"));
                case "member" -> DomainValidator.member(item.get("value"));
                default -> throw new IllegalArgumentException("unknown fixture");
            };
            assertThat(actual).as(item.get("kind").asString()).isEqualTo(item.get("valid").asBoolean());
        }
    }
}
