package com.learnai.jobs;

import com.learnai.client.AiEvent;
import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.entity.Document;
import com.learnai.entity.Job;
import com.learnai.entity.enums.JobStatus;
import com.learnai.entity.enums.JobType;
import com.learnai.harness.SseWriter;
import com.learnai.repository.DocumentRepository;
import com.learnai.repository.ImageRepository;
import com.learnai.repository.ImageSessionRepository;
import com.learnai.repository.JobRepository;
import com.learnai.service.image.ImageService;
import com.learnai.storage.FileStorage;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import reactor.core.publisher.Flux;

import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ScheduledExecutorService;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.answers;
import static com.learnai.FeatureTestSupport.caps;
import static com.learnai.FeatureTestSupport.noTx;
import static com.learnai.FeatureTestSupport.withReasons;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * A job that fails because a feature is not installed stores the "not installed" text, and its `error` event (live
 * and for a client that connects later) keeps `details {feature, reason}` so the client can show its own EN/KM text.
 * A feature that is installed but not running keeps the "not running" text and is retryable.
 */
class JobFeatureErrorTest {

    private static final UUID USER = UUID.randomUUID();
    private static final String DOCS_OFF = AiFeatures.Feature.DOCUMENTS.message;
    private static final String DOCS_NOT_RUNNING = "Documents cannot be used right now because Ollama is not running. "
            + "Run ./start.sh in the Lumen folder.";

    private final JobRepository jobs = mock(JobRepository.class);
    private final DocumentRepository documents = mock(DocumentRepository.class);
    private final JobEventBus bus = mock(JobEventBus.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final JobService jobService = new JobService(jobs, documents, bus, JSON,
            mock(ScheduledExecutorService.class), noTx());
    private final IngestJobHandler ingest = new IngestJobHandler(ai, new AiFeatures(ai), jobs, documents, jobService,
            bus, noTx(), JSON);
    private final UUID docId = UUID.randomUUID();
    private Job job;

    @BeforeEach
    void setUp() {
        job = job(JobType.INGEST, "{\"documentId\":\"" + docId + "\"}");
        when(documents.findById(docId)).thenReturn(Optional.of(Document.builder().id(docId).userId(USER)
                .filename("notes.pdf").mime("application/pdf").storagePath("u/notes.pdf").build()));
    }

    private Job job(JobType type, String payload) {
        Job j = Job.builder().id(UUID.randomUUID()).userId(USER).type(type).status(JobStatus.RUNNING)
                .payload(JSON.readTree(payload)).build();
        when(jobs.findById(j.getId())).thenReturn(Optional.of(j));
        return j;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> publishedError(Job j) {
        ArgumentCaptor<Object> data = ArgumentCaptor.forClass(Object.class);
        verify(bus).publish(eq(j.getId()), eq("error"), data.capture());
        return (Map<String, Object>) data.getValue();
    }

    private void assertNotInstalled(Map<String, Object> event, String feature) {
        assertThat(event).containsEntry("code", "FEATURE_UNAVAILABLE").containsEntry("retryable", false)
                .containsEntry("details", Map.of("feature", feature, "reason", "notInstalled"));
    }

    private void assertNotRunning(Map<String, Object> event) {
        assertThat(event).containsEntry("code", "FEATURE_UNAVAILABLE").containsEntry("retryable", true)
                .containsEntry("message", DOCS_NOT_RUNNING)
                .containsEntry("details", Map.of("feature", "documents", "reason", "notRunning"));
    }

    @Test
    void anIngestRefusedInTheStreamStoresTheNotInstalledText() {
        answers(ai, caps("""
                {"documents":false}"""));
        when(ai.ingest(any())).thenReturn(Flux.just(new AiEvent("error", JSON.readTree("""
                {"code":"FEATURE_UNAVAILABLE","message":"Embeddings are off.","retryable":false,
                 "details":{"feature":"documents"}}"""))));

        ingest.run(job.getId());

        verify(documents).failIfOpen(docId, DOCS_OFF);
        assertThat(job.getStatus()).isEqualTo(JobStatus.FAILED);
        assertThat(job.getError()).isEqualTo(DOCS_OFF);
        assertThat(job.getResult().path("errorCode").asString()).isEqualTo("FEATURE_UNAVAILABLE");
        assertThat(job.getResult().path("feature").asString()).isEqualTo("documents");
        assertThat(job.getResult().path("reason").asString()).isEqualTo("notInstalled");
        Map<String, Object> event = publishedError(job);
        assertNotInstalled(event, "documents");
        assertThat(event).containsEntry("message", DOCS_OFF);
    }

    @Test
    void anIngestRefusedBeforeTheStreamStoresTheNotInstalledText() {
        answers(ai, caps("""
                {"documents":false}"""));
        when(ai.ingest(any())).thenReturn(Flux.error(new AiServiceException(HttpStatus.SERVICE_UNAVAILABLE,
                "FEATURE_UNAVAILABLE", "Embeddings are off.", false, Map.of("feature", "documents"))));

        ingest.run(job.getId());

        verify(documents).failIfOpen(docId, DOCS_OFF);
        assertThat(job.getError()).isEqualTo(DOCS_OFF);
        assertNotInstalled(publishedError(job), "documents");
    }

    @Test
    void anEmbeddingFailureWhileDocumentsAreReportedOffBecomesARefusal() {
        // The embedding model was removed after the upload was accepted: the AI service says EMBED_FAILED.
        answers(ai, caps("""
                {"documents":false}"""));
        when(ai.ingest(any())).thenReturn(Flux.just(new AiEvent("error", JSON.readTree("""
                {"code":"EMBED_FAILED","message":"embedding failed","retryable":false}"""))));

        ingest.run(job.getId());

        verify(documents).failIfOpen(docId, DOCS_OFF);
        assertNotInstalled(publishedError(job), "documents");
    }

    @Test
    void anIngestRefusedBecauseOllamaIsStoppedStaysRetryableWithTheNotRunningText() {
        answers(ai, withReasons(caps("""
                {"documents":false}"""), """
                {"documents":"notRunning"}"""));
        when(ai.ingest(any())).thenReturn(Flux.just(new AiEvent("error", JSON.readTree("""
                {"code":"FEATURE_UNAVAILABLE","message":"%s","retryable":true,
                 "details":{"feature":"documents","reason":"notRunning","extra":1}}""".formatted(DOCS_NOT_RUNNING)))));

        ingest.run(job.getId());

        verify(documents).failIfOpen(docId, DOCS_NOT_RUNNING);
        assertThat(job.getResult().path("reason").asString()).isEqualTo("notRunning");
        assertNotRunning(publishedError(job));
        SseWriter late = mock(SseWriter.class);
        jobService.terminal(job, late);
        ArgumentCaptor<Object> data = ArgumentCaptor.forClass(Object.class);
        verify(late).finish(eq("error"), data.capture());
        assertThat(data.getValue()).isEqualTo(publishedError(job));
    }

    @Test
    void anEmbeddingFailureWhileOllamaIsStoppedIsNotCalledNotInstalled() {
        answers(ai, withReasons(caps("""
                {"documents":false}"""), """
                {"documents":"notRunning"}"""));
        when(ai.ingest(any())).thenReturn(Flux.just(new AiEvent("error", JSON.readTree("""
                {"code":"EMBED_FAILED","message":"embedding failed","retryable":false}"""))));

        ingest.run(job.getId());

        verify(documents).failIfOpen(docId, DOCS_NOT_RUNNING);
        assertNotRunning(publishedError(job));
    }

    @Test
    void aProblemWithTheFileKeepsItsCodeAndHasNoFeature() {
        answers(ai, caps("""
                {"documents":true}"""));
        when(ai.ingest(any())).thenReturn(Flux.just(new AiEvent("error", JSON.readTree("""
                {"code":"SCANNED_PDF","message":"scanned","retryable":false}"""))));

        ingest.run(job.getId());

        Map<String, Object> event = publishedError(job);
        assertThat(event).containsEntry("code", "SCANNED_PDF").doesNotContainKey("details");
        assertThat(job.getResult().has("feature")).isFalse();
    }

    @Test
    void aClientThatConnectsAfterTheFailureGetsTheSameDetails() {
        answers(ai, caps("""
                {"documents":false}"""));
        when(ai.ingest(any())).thenReturn(Flux.just(new AiEvent("error", JSON.readTree("""
                {"code":"FEATURE_UNAVAILABLE","message":"off","retryable":false,"details":{"feature":"documents"}}"""))));
        ingest.run(job.getId());
        SseWriter late = mock(SseWriter.class);

        jobService.terminal(job, late);

        ArgumentCaptor<Object> data = ArgumentCaptor.forClass(Object.class);
        verify(late).finish(eq("error"), data.capture());
        assertThat(data.getValue()).isEqualTo(publishedError(job));
    }

    @Test
    void anImageJobRefusedByTheAiServiceKeepsTheFeature() {
        Job bg = job(JobType.BG_REMOVAL, "{\"parentId\":\"" + UUID.randomUUID() + "\"}");
        ImageRepository images = mock(ImageRepository.class);
        com.learnai.entity.Image parent = com.learnai.entity.Image.builder().id(UUID.randomUUID()).userId(USER)
                .sessionId(UUID.randomUUID()).storagePath("u/a.png").width(1024).height(1024).build();
        when(images.findById(any())).thenReturn(Optional.of(parent));
        ImageService imageService = mock(ImageService.class);
        when(imageService.pathFor(any(), any())).thenReturn("u/b.png");
        when(ai.removeBackground(anyString(), anyString())).thenThrow(new AiServiceException(
                HttpStatus.SERVICE_UNAVAILABLE, "FEATURE_UNAVAILABLE",
                "Background removal is not installed on this computer.", false,
                Map.of("feature", "bgRemoval", "reason", "notInstalled")));
        ImageJobHandler handler = new ImageJobHandler(ai, jobs, images, mock(ImageSessionRepository.class),
                imageService, mock(FileStorage.class), jobService, bus, noTx(), JSON);

        handler.run(bg.getId());

        assertThat(bg.getStatus()).isEqualTo(JobStatus.FAILED);
        assertThat(bg.getResult().path("feature").asString()).isEqualTo("bgRemoval");
        assertNotInstalled(publishedError(bg), "bgRemoval");
    }
}
