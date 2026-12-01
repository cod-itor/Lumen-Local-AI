package com.learnai;

import com.learnai.client.AiServiceClient;
import com.learnai.config.AppProperties;
import com.learnai.exception.ApiException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.SimpleTransactionStatus;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.when;

/** Shared bits for the unit tests of the feature flags (no database, no AI service). */
public final class FeatureTestSupport {

    public static final ObjectMapper JSON = JsonMapper.builder().build();

    private FeatureTestSupport() {}

    /** `/capabilities` of an AI service with the given `features` object (JSON text) and host models. */
    public static JsonNode caps(String features, String... hostModels) {
        StringBuilder models = new StringBuilder();
        for (String m : hostModels) models.append(models.isEmpty() ? "" : ",").append('"').append(m).append('"');
        return JSON.readTree("{\"profile\":\"full\",\"rulesVersion\":\"rules-test\",\"features\":" + features
                + ",\"hostChatModels\":[" + models + "],\"defaultChatModel\":"
                + (hostModels.length == 0 ? "\"llama3.2\"" : "\"" + hostModels[0] + "\"") + "}");
    }

    /** The same answer with `featureReasons` (JSON text), e.g. `{"documents":"notRunning"}`. */
    public static JsonNode withReasons(JsonNode caps, String reasons) {
        ((ObjectNode) caps).set("featureReasons", JSON.readTree(reasons));
        return caps;
    }

    public static void answers(AiServiceClient ai, JsonNode caps) {
        when(ai.capabilities()).thenReturn(caps);
    }

    /** Runs every callback at once, as if in a transaction that always commits. */
    public static TransactionTemplate noTx() {
        return new TransactionTemplate(new PlatformTransactionManager() {
            @Override
            public TransactionStatus getTransaction(TransactionDefinition definition) {
                return new SimpleTransactionStatus();
            }

            @Override
            public void commit(TransactionStatus status) {
                // nothing to commit
            }

            @Override
            public void rollback(TransactionStatus status) {
                // nothing to roll back
            }
        });
    }

    public static AppProperties props() {
        return new AppProperties("http://localhost:3000",
                new AppProperties.Jwt("test-secret-test-secret-test-secret-0123456789", 30, 14),
                new AppProperties.AiService("http://127.0.0.1:9", null, "test", 1000, 60, 60, 180, 900),
                "target/test-storage", 25, 500, new AppProperties.Harness(10, 32, false, false, "", true), "");
    }

    /** The refusal every feature that is not installed gets: 503 FEATURE_UNAVAILABLE, `details {feature, reason}`. */
    public static void assertUnavailable(Throwable t, String feature, String message) {
        assertUnavailable(t, feature, "notInstalled", message);
    }

    /** The same for the reason given (notInstalled | notRunning). */
    public static void assertUnavailable(Throwable t, String feature, String reason, String message) {
        assertThat(t).isInstanceOf(ApiException.class).hasMessage(message);
        ApiException e = (ApiException) t;
        assertThat(e.getStatus().value()).isEqualTo(503);
        assertThat(e.getCode()).isEqualTo("FEATURE_UNAVAILABLE");
        assertThat(e.getDetails()).isEqualTo(java.util.Map.of("feature", feature, "reason", reason));
    }
}
