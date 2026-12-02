package com.learnai.client;

import com.learnai.config.AppProperties;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.props;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** POST /translate through the real HTTP client: the body sent, the timeout, and how its errors come back. */
class AiTranslateTest {

    private HttpServer server;
    private final AtomicReference<String> received = new AtomicReference<>();

    private AiServiceClient answering(int status, String body) throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/translate", ex -> {
            received.set(new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            byte[] out = body.getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(status, out.length);
            ex.getResponseBody().write(out);
            ex.close();
        });
        server.start();
        AppProperties p = props();
        AppProperties.AiService a = p.aiService();
        return new AiServiceClient(new AppProperties(p.publicUrl(), p.jwt(), new AppProperties.AiService(
                "http://127.0.0.1:" + server.getAddress().getPort(), a.wsUrl(), a.token(), a.connectTimeoutMs(),
                a.prepareTimeoutS(), a.generateIdleTimeoutS(), a.finalizeTimeoutS(), a.jobTimeoutS()),
                p.storageDir(), p.maxUploadMb(), p.userStorageQuotaMb(), p.harness(), p.adminEmails()), JSON);
    }

    @AfterEach
    void stop() {
        if (server != null) server.stop(0);
    }

    @Test
    void sendsTextSourceAndTargetAndReadsTheText() throws Exception {
        AiServiceClient c = answering(200, "{\"text\":\"ទន្លេ\"}");
        assertThat(c.translate("River", "EN", "KM").path("text").asString()).isEqualTo("ទន្លេ");
        assertThat(JSON.readTree(received.get())).isEqualTo(JSON.readTree("""
                {"text":"River","source":"EN","target":"KM"}"""));
        assertThat(AiServiceClient.TRANSLATE_TIMEOUT.toSeconds()).isGreaterThanOrEqualTo(120);
    }

    @Test
    void aTranslatorThatFailedToLoadIsTheFeatureNotRunning() throws Exception {
        AiServiceClient c = answering(503, """
                {"code":"MODEL_UNAVAILABLE","message":"Khmer translation could not start this time. Try again in a minute.",
                 "retryable":true}""");
        assertThatThrownBy(() -> c.translate("River", "EN", "KM")).isInstanceOfSatisfying(AiServiceException.class,
                e -> {
                    assertThat(e.getStatus().value()).isEqualTo(503);
                    assertThat(e.getCode()).isEqualTo("FEATURE_UNAVAILABLE");
                    assertThat(e.getDetails()).isEqualTo(Map.of("feature", "translation", "reason", "notRunning"));
                    assertThat(e.isRetryable()).isTrue();
                    assertThat(e.getMessage()).startsWith("Khmer translation could not start");
                });
    }

    @Test
    void aTranslatorThatIsNotInstalledStaysFeatureUnavailable() throws Exception {
        AiServiceClient c = answering(503, """
                {"code":"FEATURE_UNAVAILABLE","message":"Khmer translation is not installed.","retryable":false,
                 "details":{"feature":"translation","reason":"notInstalled"}}""");
        assertThatThrownBy(() -> c.translate("River", "EN", "KM")).isInstanceOfSatisfying(AiServiceException.class,
                e -> {
                    assertThat(e.getCode()).isEqualTo("FEATURE_UNAVAILABLE");
                    assertThat(e.getDetails()).isEqualTo(Map.of("feature", "translation", "reason", "notInstalled"));
                });
    }

    @Test
    void anAiServiceThatIsDownIsAiServiceUnavailable() {
        AiServiceClient c = new AiServiceClient(props(), JSON); // port 9: nothing listens
        assertThatThrownBy(() -> c.translate("River", "EN", "KM")).isInstanceOfSatisfying(AiServiceException.class,
                e -> assertThat(e.getCode()).isEqualTo("AI_SERVICE_UNAVAILABLE"));
    }
}
