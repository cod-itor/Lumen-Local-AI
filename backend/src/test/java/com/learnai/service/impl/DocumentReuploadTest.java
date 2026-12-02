package com.learnai.service.impl;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.dto.response.UploadResponse;
import com.learnai.entity.Document;
import com.learnai.entity.Job;
import com.learnai.entity.enums.DocumentStatus;
import com.learnai.entity.enums.JobType;
import com.learnai.jobs.JobService;
import com.learnai.repository.DocumentRepository;
import com.learnai.repository.ImageRepository;
import com.learnai.repository.JobRepository;
import com.learnai.storage.FileStorage;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;

import java.nio.charset.StandardCharsets;
import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.answers;
import static com.learnai.FeatureTestSupport.caps;
import static com.learnai.FeatureTestSupport.noTx;
import static com.learnai.FeatureTestSupport.props;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Uploading a file again whose earlier copy failed to index (e.g. while Ollama was stopped) indexes that copy again
 * instead of leaving it FAILED; a READY copy is still answered as a duplicate.
 */
class DocumentReuploadTest {

    private static final UUID USER = UUID.randomUUID();
    private static final byte[] BYTES = "Plants make food from sunlight.".getBytes(StandardCharsets.UTF_8);

    private final DocumentRepository documents = mock(DocumentRepository.class);
    private final ImageRepository images = mock(ImageRepository.class);
    private final JobRepository jobs = mock(JobRepository.class);
    private final FileStorage storage = mock(FileStorage.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final DocumentServiceImpl service = new DocumentServiceImpl(documents, images, jobs, mock(JobService.class),
            storage, props(), ai, new AiFeatures(ai), mock(JdbcTemplate.class), noTx(), JSON,
            mock(com.learnai.repository.PageDocRepository.class));
    private final MockMultipartFile notes = new MockMultipartFile("file", "notes.txt", "text/plain", BYTES);

    @BeforeEach
    void setUp() {
        answers(ai, caps("""
                {"documents":true}"""));
        when(documents.findFirstByUserIdAndSha256AndStatus(eq(USER), anyString(), any())).thenReturn(Optional.empty());
        when(storage.documentPath(eq(USER), any(), eq("txt"))).thenReturn("u/new/original.txt");
        when(documents.saveAndFlush(any())).thenAnswer(i -> i.getArgument(0));
        when(jobs.saveAndFlush(any())).thenAnswer(i -> {
            Job j = i.getArgument(0);
            j.setId(UUID.randomUUID());
            return j;
        });
    }

    private Document stored(DocumentStatus status) {
        Document d = Document.builder().id(UUID.randomUUID()).userId(USER).filename("notes.txt").mime("text/plain")
                .sizeBytes(BYTES.length).sha256("x").storagePath("u/old/original.txt").status(status)
                .error(status == DocumentStatus.FAILED ? "Documents cannot be used right now." : null).build();
        when(documents.findFirstByUserIdAndSha256AndStatus(eq(USER), anyString(), eq(status)))
                .thenReturn(Optional.of(d));
        return d;
    }

    private Job savedJob() {
        ArgumentCaptor<Job> job = ArgumentCaptor.forClass(Job.class);
        verify(jobs).saveAndFlush(job.capture());
        return job.getValue();
    }

    @Test
    void aFailedCopyIsIndexedAgainLikeAFreshUpload() {
        Document failed = stored(DocumentStatus.FAILED);
        when(documents.reopenFailed(failed.getId(), USER)).thenReturn(1);
        Document reopened = Document.builder().id(failed.getId()).userId(USER).filename("notes.txt")
                .mime("text/plain").sizeBytes(BYTES.length).sha256("x").storagePath(failed.getStoragePath())
                .status(DocumentStatus.UPLOADED).build();
        when(documents.findById(failed.getId())).thenReturn(Optional.of(reopened));

        UploadResponse r = service.upload(USER, notes);

        Job job = savedJob();
        assertThat(job.getType()).isEqualTo(JobType.INGEST);
        assertThat(job.getPayload().path("documentId").asString()).isEqualTo(failed.getId().toString());
        assertThat(r.jobId()).isEqualTo(job.getId());
        assertThat(r.duplicate()).isFalse();
        assertThat(r.document().id()).isEqualTo(failed.getId());
        assertThat(r.document().status()).isEqualTo(DocumentStatus.UPLOADED);
        assertThat(r.document().error()).isNull();
        verify(storage).write(failed.getStoragePath(), BYTES);
        verify(documents, never()).saveAndFlush(any()); // no second copy
        verify(documents, never()).totalBytes(any()); // nothing new is stored: no quota check
    }

    @Test
    void aReadyCopyIsStillADuplicateWithoutAJob() {
        Document ready = stored(DocumentStatus.READY);

        UploadResponse r = service.upload(USER, notes);

        assertThat(r.duplicate()).isTrue();
        assertThat(r.jobId()).isNull();
        assertThat(r.document().id()).isEqualTo(ready.getId());
        verify(documents, never()).reopenFailed(any(), any());
        verify(jobs, never()).saveAndFlush(any());
    }

    @Test
    void aReadyCopyWinsOverAnOlderFailedOne() {
        // Re-indexing the FAILED copy as well would leave two READY copies of the same file.
        Document ready = stored(DocumentStatus.READY);
        stored(DocumentStatus.FAILED);

        UploadResponse r = service.upload(USER, notes);

        assertThat(r.duplicate()).isTrue();
        assertThat(r.jobId()).isNull();
        assertThat(r.document().id()).isEqualTo(ready.getId());
        verify(documents, never()).reopenFailed(any(), any());
        verify(jobs, never()).saveAndFlush(any());
        verify(storage, never()).write(anyString(), any());
    }

    @Test
    void aFailedCopyAnotherUploadReopenedFirstLeavesThisOneAsBefore() {
        Document failed = stored(DocumentStatus.FAILED);
        when(documents.reopenFailed(failed.getId(), USER)).thenReturn(0);

        UploadResponse r = service.upload(USER, notes);

        assertThat(r.document().id()).isNotEqualTo(failed.getId());
        assertThat(savedJob().getPayload().path("documentId").asString()).isEqualTo(r.document().id().toString());
        verify(storage, never()).write(eq(failed.getStoragePath()), any());
    }

    @Test
    void withoutAnEarlierCopyANewDocumentIsStored() {
        UploadResponse r = service.upload(USER, notes);

        assertThat(r.duplicate()).isFalse();
        assertThat(savedJob().getPayload().path("documentId").asString()).isEqualTo(r.document().id().toString());
        verify(storage).write("u/new/original.txt", BYTES);
        verify(documents, never()).reopenFailed(any(), any());
    }
}
