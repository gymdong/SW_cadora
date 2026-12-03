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

    @Test
    void largeHistoryKeepsOwnerIsolationAndEvidenceOrder() {
        var runs = new java.util.ArrayList<AlertRules.Run>();
        runs.add(new AlertRules.Run("mine", "a", true, null, "start-a"));
        runs.add(new AlertRules.Run("theirs", "b", true, null, "start-b"));
        for (int i=0; i<20; i++) runs.add(new AlertRules.Run("run-"+i, "c", true, null, "start-"+i));
        var files = new java.util.ArrayList<AlertRules.File>();
        for (int i=0; i<10000; i++) files.add(new AlertRules.File("noise-"+i, "c", "unrelated", "other/"+i, "source", "feature"));
        files.add(new AlertRules.File("mine-file", "a", "mine", "src/auth/a.java", "source", "feature"));
        files.add(new AlertRules.File("wrong-owner", "c", "theirs", "src/auth/no.java", "source", "feature"));
        files.add(new AlertRules.File("their-file", "b", "theirs", "src/auth/b.java", "source", "feature"));
        var alerts=AlertRules.compute(new AlertRules.Input("a", "main", runs, files));
        assertThat(alerts).hasSize(1);
        assertThat(alerts.getFirst().type()).isEqualTo("sim");
        assertThat(alerts.getFirst().evidence()).containsExactly("start-a", "start-b", "mine-file", "their-file");
    }

}
