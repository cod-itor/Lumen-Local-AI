package com.learnai.controller;

import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.caps;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** GET /api/system/status: the feature flags of API_CONTRACT §4.11, including `documents` and `voiceKhmer`. */
class SystemControllerTest {

    private static final String[] ALL = {"hostChat", "documents", "images", "bgRemoval", "voice", "voiceKhmer",
            "tts", "translation", "webSearch", "guardClassifier"};

    private final AiServiceClient ai = mock(AiServiceClient.class);
    private SystemController controller;

    @BeforeEach
    void setUp() {
        controller = new SystemController(ai, JSON);
        when(ai.status()).thenThrow(AiServiceException.unavailable());
    }

    @Test
    void passesTheNewFlags() {
        when(ai.capabilities()).thenReturn(caps("""
                {"hostChat":true,"documents":true,"voice":true,"voiceKhmer":true,"translation":false}"""));
        JsonNode f = controller.status().path("ai").path("features");
        assertThat(f.path("documents").asBoolean()).isTrue();
        assertThat(f.path("voiceKhmer").asBoolean()).isTrue();
        assertThat(f.path("hostChat").asBoolean()).isTrue();
        assertThat(f.path("translation").asBoolean()).isFalse();
        assertThat(f.propertyNames()).containsExactly(ALL);
    }

    @Test
    void anOlderAiServiceWithoutTheNewKeysReportsThemOff() {
        when(ai.capabilities()).thenReturn(caps("""
                {"hostChat":true,"voice":true,"webSearch":true}"""));
        JsonNode f = controller.status().path("ai").path("features");
        assertThat(f.path("documents").isBoolean()).isTrue();
        assertThat(f.path("documents").asBoolean()).isFalse();
        assertThat(f.path("voiceKhmer").asBoolean()).isFalse();
        assertThat(f.path("voice").asBoolean()).isTrue();
        assertThat(f.path("webSearch").asBoolean()).isTrue();
        assertThat(f.propertyNames()).containsExactly(ALL);
    }

    @Test
    void eachFalseFlagHasItsReason() {
        when(ai.capabilities()).thenReturn(com.learnai.FeatureTestSupport.withReasons(caps("""
                {"hostChat":false,"documents":false,"webSearch":true,"voice":false}"""), """
                {"hostChat":"notRunning","documents":"notRunning","voice":"notInstalled","images":"other"}"""));
        JsonNode r = controller.status().path("ai").path("featureReasons");
        assertThat(r.path("hostChat").asString()).isEqualTo("notRunning");
        assertThat(r.path("documents").asString()).isEqualTo("notRunning");
        assertThat(r.path("voice").asString()).isEqualTo("notInstalled");
        assertThat(r.path("images").asString()).isEqualTo("notInstalled"); // not a known reason
        assertThat(r.path("tts").asString()).isEqualTo("notInstalled"); // no key from the AI service
        assertThat(r.has("webSearch")).isFalse(); // on
    }

    @Test
    void anOlderAiServiceWithoutReasonsReportsNotInstalled() {
        when(ai.capabilities()).thenReturn(caps("""
                {"hostChat":true,"documents":false}"""));
        JsonNode r = controller.status().path("ai").path("featureReasons");
        assertThat(r.path("documents").asString()).isEqualTo("notInstalled");
        assertThat(r.has("hostChat")).isFalse();
    }

    @Test
    void everyFlagIsOffWhileTheAiServiceIsDown() {
        when(ai.capabilities()).thenThrow(AiServiceException.unavailable());
        JsonNode a = controller.status().path("ai");
        assertThat(a.path("reachable").asBoolean(true)).isFalse();
        for (String k : ALL) assertThat(a.path("features").path(k).asBoolean(true)).as(k).isFalse();
        assertThat(a.path("features").propertyNames()).containsExactly(ALL);
        assertThat(a.path("featureReasons").isObject()).isTrue();
        assertThat(a.path("featureReasons").isEmpty()).isTrue();
    }
}
