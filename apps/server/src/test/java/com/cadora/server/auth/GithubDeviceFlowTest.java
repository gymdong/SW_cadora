package com.cadora.server.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import java.time.*;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class GithubDeviceFlowTest {
    private final JsonMapper json=new JsonMapper();
    static class MutableClock extends Clock {
        Instant now=Instant.parse("2026-01-01T00:00:00Z");
        public ZoneId getZone(){return ZoneOffset.UTC;} public Clock withZone(ZoneId zone){return this;} public Instant instant(){return now;}
        void advance(int seconds){now=now.plusSeconds(seconds);}
    }
    class MockProvider implements GithubDeviceFlow.Provider {
        String response="{\"error\":\"authorization_pending\"}"; boolean fail;
        public JsonNode device(String id){if(fail)throw new IllegalStateException();return json.readTree("{\"device_code\":\"device\",\"user_code\":\"ABCD\",\"verification_uri\":\"https://github.com/login/device\",\"interval\":5,\"expires_in\":60}");}
        public JsonNode poll(String id,String code){if(fail)throw new IllegalStateException();return json.readTree(response);}
        public JsonNode user(String token){return json.readTree("{\"id\":123,\"login\":\"tester\",\"name\":null,\"avatar_url\":\"https://example.test/avatar\"}");}
    }
    @Test void pendingSlowDownAndSuccess() {
        var clock=new MutableClock();var provider=new MockProvider();var flow=new GithubDeviceFlow("client",provider,clock);
        assertThat(flow.start().interval()).isEqualTo(5);assertThat(flow.poll("device").status()).isEqualTo("slow_down");
        clock.advance(5);assertThat(flow.poll("device").status()).isEqualTo("pending");
        provider.response="{\"error\":\"slow_down\"}";clock.advance(5);assertThat(flow.poll("device").retryAfter()).isEqualTo(10);
        provider.response="{\"access_token\":\"provider-secret\"}";clock.advance(10);
        var result=flow.poll("device");assertThat(result.status()).isEqualTo("success");assertThat(result.identity().githubId()).isEqualTo("123");
        assertThat(flow.poll("device").status()).isEqualTo("expired");
    }
    @Test void denialExpiryAndUnavailable() {
        var clock=new MutableClock();var provider=new MockProvider();var flow=new GithubDeviceFlow("client",provider,clock);
        flow.start();clock.advance(5);provider.response="{\"error\":\"access_denied\"}";assertThat(flow.poll("device").status()).isEqualTo("denied");
        flow.start();clock.advance(60);assertThat(flow.poll("device").status()).isEqualTo("expired");
        provider.fail=true;assertThatThrownBy(flow::start).isInstanceOf(GithubDeviceFlow.Unavailable.class);
        assertThatThrownBy(()->new GithubDeviceFlow("",provider,clock).start()).isInstanceOf(GithubDeviceFlow.NotConfigured.class);
    }
}
