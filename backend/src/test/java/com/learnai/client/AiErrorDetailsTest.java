package com.learnai.client;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.web.reactive.function.client.WebClientResponseException;

import java.nio.charset.StandardCharsets;
import java.util.Map;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.props;
import static org.assertj.core.api.Assertions.assertThat;

/** An AI JSON error becomes the backend's error body; a feature refusal keeps `details.feature` and `.reason`. */
class AiErrorDetailsTest {

    private final AiServiceClient client = new AiServiceClient(props(), JSON);

    private AiServiceException mapped(int status, String body) {
        return (AiServiceException) client.map(WebClientResponseException.create(status, "x", new HttpHeaders(),
                body.getBytes(StandardCharsets.UTF_8), StandardCharsets.UTF_8));
    }

    @Test
    void aFeatureRefusalKeepsItsFeatureAndAMissingReasonIsNotInstalled() {
        AiServiceException e = mapped(503, """
                {"code":"FEATURE_UNAVAILABLE","message":"Documents are not installed.","retryable":false,
                 "details":{"feature":"documents"}}""");
        assertThat(e.getStatus().value()).isEqualTo(503);
        assertThat(e.getCode()).isEqualTo("FEATURE_UNAVAILABLE");
        assertThat(e.getMessage()).isEqualTo("Documents are not installed.");
        assertThat(e.getDetails()).isEqualTo(Map.of("feature", "documents", "reason", "notInstalled"));
        assertThat(e.feature()).isEqualTo("documents");
        assertThat(e.reason()).isEqualTo("notInstalled");
    }

    @Test
    void onlyTheFeatureAndTheReasonAreTakenFromTheAiDetails() {
        AiServiceException e = mapped(503, """
                {"code":"FEATURE_UNAVAILABLE","message":"off","details":{"feature":"images","path":"/models/flux"}}""");
        assertThat(e.getDetails()).isEqualTo(Map.of("feature", "images", "reason", "notInstalled"));
    }

    @Test
    void aRefusalKeepsItsReasonAndSaysItselfWhetherToTryAgain() {
        // /generate answers this before any streaming when Ollama is stopped.
        AiServiceException running = mapped(503, """
                {"code":"FEATURE_UNAVAILABLE","message":"Chat with the built-in model cannot be used right now.",
                 "retryable":true,"details":{"feature":"hostChat","reason":"notRunning","probe":"x"}}""");
        assertThat(running.getDetails()).isEqualTo(Map.of("feature", "hostChat", "reason", "notRunning"));
        assertThat(running.reason()).isEqualTo("notRunning");
        assertThat(running.isRetryable()).isTrue();

        AiServiceException installed = mapped(503, """
                {"code":"FEATURE_UNAVAILABLE","message":"off","retryable":false,
                 "details":{"feature":"images","reason":"notInstalled"}}""");
        assertThat(installed.getDetails()).isEqualTo(Map.of("feature", "images", "reason", "notInstalled"));
        assertThat(installed.isRetryable()).isFalse();
    }

    @Test
    void anUnknownReasonIsNotInstalled() {
        assertThat(mapped(503, """
                {"code":"FEATURE_UNAVAILABLE","message":"off","details":{"feature":"images","reason":"broken"}}""")
                .getDetails()).isEqualTo(Map.of("feature", "images", "reason", "notInstalled"));
    }

    @Test
    void otherErrorsHaveNoDetails() {
        assertThat(mapped(503, """
                {"code":"MODEL_UNAVAILABLE","message":"The host model is not reachable.","retryable":true}""")
                .getDetails()).isNull();
        assertThat(mapped(500, "not json").getDetails()).isNull();
    }
}
