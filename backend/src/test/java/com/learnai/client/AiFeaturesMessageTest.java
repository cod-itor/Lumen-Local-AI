package com.learnai.client;

import com.learnai.client.AiFeatures.Feature;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

import java.util.Map;

import static com.learnai.FeatureTestSupport.caps;
import static com.learnai.FeatureTestSupport.withReasons;
import static org.assertj.core.api.Assertions.assertThat;

/**
 * The text and `details` of a backend refusal follow `featureReasons` (shared rules, Amendment 1): notRunning says
 * to run ./start.sh, with the AI service's own wording; anything else is "not installed".
 */
class AiFeaturesMessageTest {

    private static JsonNode reasons(String features, String reasons) {
        return withReasons(caps(features), reasons);
    }

    @Test
    void notRunningUsesTheSameTextsAsTheAiService() {
        JsonNode c = reasons("""
                {"hostChat":false,"documents":false,"webSearch":false}""", """
                {"hostChat":"notRunning","documents":"notRunning","webSearch":"notRunning"}""");
        assertThat(AiFeatures.message(Feature.HOST_CHAT, c)).isEqualTo("Chat with the built-in model cannot be used "
                + "right now because Ollama is not running. Run ./start.sh in the Lumen folder.");
        assertThat(AiFeatures.message(Feature.DOCUMENTS, c)).isEqualTo("Documents cannot be used right now because "
                + "Ollama is not running. Run ./start.sh in the Lumen folder.");
        assertThat(AiFeatures.message(Feature.WEB_SEARCH, c)).isEqualTo("Web search cannot be used right now because "
                + "Ollama is not running. Run ./start.sh in the Lumen folder.");
        assertThat(AiFeatures.unavailable(Feature.DOCUMENTS, c).getDetails())
                .isEqualTo(Map.of("feature", "documents", "reason", "notRunning"));
    }

    @Test
    void webSearchNamesTheSearchServiceOnlyWhenOllamaIsKnownToAnswer() {
        assertThat(AiFeatures.message(Feature.WEB_SEARCH, reasons("""
                {"documents":true,"webSearch":false}""", """
                {"webSearch":"notRunning"}"""))).isEqualTo("Web search cannot be used right now because the search "
                + "service is not running. Run ./start.sh in the Lumen folder.");
        // Documents not installed: Ollama may answer or not, so neither program is named.
        assertThat(AiFeatures.message(Feature.WEB_SEARCH, reasons("""
                {"documents":false,"webSearch":false}""", """
                {"documents":"notInstalled","webSearch":"notRunning"}"""))).isEqualTo("Web search cannot be used right "
                + "now because a program it needs is not running. Run ./start.sh in the Lumen folder.");
    }

    @Test
    void noReasonOrAnUnknownOneIsNotInstalled() {
        JsonNode older = caps("""
                {"documents":false}""");
        assertThat(AiFeatures.message(Feature.DOCUMENTS, older)).isEqualTo(Feature.DOCUMENTS.message);
        assertThat(AiFeatures.unavailable(Feature.DOCUMENTS, older).getDetails())
                .isEqualTo(Map.of("feature", "documents", "reason", "notInstalled"));
        assertThat(AiFeatures.reason(reasons("""
                {"documents":false}""", """
                {"documents":"later"}"""), Feature.DOCUMENTS)).isEqualTo("notInstalled");
        assertThat(AiFeatures.unavailable(Feature.DOCUMENTS, null).getDetails())
                .isEqualTo(Map.of("feature", "documents", "reason", "notInstalled"));
    }

    @Test
    void featuresThatNeedNoRunningProgramAreAlwaysNotInstalled() {
        JsonNode c = reasons("""
                {"voice":false,"images":false}""", """
                {"voice":"notRunning","images":"notRunning"}""");
        assertThat(AiFeatures.reason(c, Feature.VOICE)).isEqualTo("notInstalled");
        assertThat(AiFeatures.message(Feature.IMAGES, c)).isEqualTo(Feature.IMAGES.message);
    }

    @Test
    void aPrefixGoesBeforeTheMessage() {
        JsonNode c = reasons("""
                {"documents":false}""", """
                {"documents":"notRunning"}""");
        assertThat(AiFeatures.unavailable(Feature.DOCUMENTS, c, "Model Test needs Documents. ").getMessage())
                .isEqualTo("Model Test needs Documents. Documents cannot be used right now because Ollama is not "
                        + "running. Run ./start.sh in the Lumen folder.");
    }
}
