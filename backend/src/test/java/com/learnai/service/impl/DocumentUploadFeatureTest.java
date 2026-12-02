package com.learnai.service.impl;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.exception.ApiException;
import com.learnai.jobs.JobService;
import com.learnai.repository.DocumentRepository;
import com.learnai.repository.ImageRepository;
import com.learnai.repository.JobRepository;
import com.learnai.storage.FileStorage;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;

import java.nio.charset.StandardCharsets;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.answers;
import static com.learnai.FeatureTestSupport.assertUnavailable;
import static com.learnai.FeatureTestSupport.caps;
import static com.learnai.FeatureTestSupport.noTx;
import static com.learnai.FeatureTestSupport.props;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/** POST /api/documents refuses before saving anything when Documents is not installed. */
class DocumentUploadFeatureTest {

    private final DocumentRepository documents = mock(DocumentRepository.class);
    private final ImageRepository images = mock(ImageRepository.class);
    private final JobRepository jobs = mock(JobRepository.class);
    private final JobService jobService = mock(JobService.class);
    private final FileStorage storage = mock(FileStorage.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final DocumentServiceImpl service = new DocumentServiceImpl(documents, images, jobs, jobService, storage,
            props(), ai, new AiFeatures(ai), mock(JdbcTemplate.class), noTx(), JSON,
            mock(com.learnai.repository.PageDocRepository.class));

    private final MockMultipartFile notes = new MockMultipartFile("file", "notes.txt", "text/plain",
            "Plants make food from sunlight.".getBytes(StandardCharsets.UTF_8));

    @Test
    void refusedWhenDocumentsAreOff() {
        answers(ai, caps("""
                {"hostChat":true,"documents":false}""", "llama3.2"));
        assertUnavailable(catchThrowable(() -> service.upload(UUID.randomUUID(), notes)), "documents",
                "Documents are not installed on this computer. Run ./setup.sh and tick Documents.");
        verifyNoInteractions(storage, documents, images, jobs, jobService);
    }

    @Test
    void refusedWhenAnOlderAiServiceDoesNotReportDocuments() {
        answers(ai, caps("""
                {"hostChat":true}""", "llama3.2"));
        assertUnavailable(catchThrowable(() -> service.upload(UUID.randomUUID(), notes)), "documents",
                AiFeatures.Feature.DOCUMENTS.message);
        verifyNoInteractions(storage, documents, jobs);
    }

    @Test
    void refusedWhileTheAiServiceIsDown() {
        when(ai.capabilities()).thenThrow(AiServiceException.unavailable());
        Throwable t = catchThrowable(() -> service.upload(UUID.randomUUID(), notes));
        assertThat(t).isInstanceOf(ApiException.class);
        assertThat(((ApiException) t).getCode()).isEqualTo("AI_SERVICE_UNAVAILABLE");
        verifyNoInteractions(storage, documents, jobs);
    }

    @Test
    void uploadGoesOnWhenDocumentsAreOn() {
        answers(ai, caps("""
                {"documents":true}"""));
        MockMultipartFile exe = new MockMultipartFile("file", "tool.exe", "application/octet-stream", new byte[] {1, 2});
        Throwable t = catchThrowable(() -> service.upload(UUID.randomUUID(), exe));
        assertThat(((ApiException) t).getCode()).isEqualTo("UNSUPPORTED_MEDIA_TYPE"); // past the feature check
    }
}
