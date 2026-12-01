package com.learnai.jobs;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.repository.DocumentRepository;
import com.learnai.repository.JobRepository;
import org.junit.jupiter.api.Test;

import java.util.Map;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.answers;
import static com.learnai.FeatureTestSupport.caps;
import static com.learnai.FeatureTestSupport.noTx;
import static com.learnai.FeatureTestSupport.withReasons;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * An ingest job that fails because Documents went away says so instead of blaming the file: "not installed" only
 * when that is the reason, the "not running" text (retryable) when Ollama is stopped.
 */
class IngestFeatureMessageTest {

    private static final String EMBED = "Could not index this document. Check that the embedding model is installed in Ollama.";
    private static final String NOT_RUNNING = "Documents cannot be used right now because Ollama is not running. "
            + "Run ./start.sh in the Lumen folder.";
    private static final Map<String, Object> DOCS_NOT_INSTALLED = Map.of("feature", "documents", "reason", "notInstalled");
    private static final Map<String, Object> DOCS_NOT_RUNNING = Map.of("feature", "documents", "reason", "notRunning");

    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final IngestJobHandler handler = new IngestJobHandler(ai, new AiFeatures(ai), mock(JobRepository.class),
            mock(DocumentRepository.class), mock(JobService.class), mock(JobEventBus.class), noTx(), JSON);

    private static IngestJobHandler.Failure failure(String code, String message, Map<String, Object> details) {
        return new IngestJobHandler.Failure(code, message, details);
    }

    @Test
    void documentsNotInstalledReplacesTheMessage() {
        answers(ai, caps("""
                {"documents":false}"""));
        assertThat(handler.classify("EMBED_FAILED", EMBED, null))
                .isEqualTo(failure("FEATURE_UNAVAILABLE", AiFeatures.Feature.DOCUMENTS.message, DOCS_NOT_INSTALLED));
        assertThat(handler.classify("MODEL_UNAVAILABLE", "The model is not available.", null))
                .isEqualTo(failure("FEATURE_UNAVAILABLE", AiFeatures.Feature.DOCUMENTS.message, DOCS_NOT_INSTALLED));
    }

    @Test
    void documentsNotRunningGivesTheNotRunningText() {
        answers(ai, withReasons(caps("""
                {"documents":false}"""), """
                {"documents":"notRunning"}"""));
        assertThat(handler.classify("EMBED_FAILED", EMBED, null))
                .isEqualTo(failure("FEATURE_UNAVAILABLE", NOT_RUNNING, DOCS_NOT_RUNNING));
    }

    @Test
    void anAiRefusalKeepsItsReason() {
        answers(ai, caps("""
                {"documents":true}"""));
        assertThat(handler.classify("FEATURE_UNAVAILABLE", "Embeddings are off.", Map.of("feature", "documents")))
                .isEqualTo(failure("FEATURE_UNAVAILABLE", AiFeatures.Feature.DOCUMENTS.message, DOCS_NOT_INSTALLED));
        assertThat(handler.classify("FEATURE_UNAVAILABLE", NOT_RUNNING, DOCS_NOT_RUNNING))
                .isEqualTo(failure("FEATURE_UNAVAILABLE", NOT_RUNNING, DOCS_NOT_RUNNING));
    }

    @Test
    void problemsWithTheFileKeepTheirMessage() {
        answers(ai, caps("""
                {"documents":false}"""));
        assertThat(handler.classify("PARSE_FAILED", "Could not read this file.", null))
                .isEqualTo(failure("PARSE_FAILED", "Could not read this file.", null));
        assertThat(handler.classify("SCANNED_PDF", "scanned", null)).isEqualTo(failure("SCANNED_PDF", "scanned", null));
    }

    @Test
    void documentsOnOrAiDownKeepTheMessage() {
        answers(ai, caps("""
                {"documents":true}"""));
        assertThat(handler.classify("EMBED_FAILED", EMBED, null)).isEqualTo(failure("EMBED_FAILED", EMBED, null));
        when(ai.capabilities()).thenThrow(AiServiceException.unavailable());
        assertThat(handler.classify("AI_SERVICE_UNAVAILABLE", "down", null))
                .isEqualTo(failure("AI_SERVICE_UNAVAILABLE", "down", null));
    }
}
