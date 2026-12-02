package com.learnai.service.impl;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.config.AppProperties;
import com.learnai.dto.response.ChunkDto;
import com.learnai.dto.response.DocumentDto;
import com.learnai.dto.response.DocumentTextDto;
import com.learnai.dto.response.PageResponse;
import com.learnai.dto.response.UploadResponse;
import com.learnai.entity.Document;
import com.learnai.entity.Job;
import com.learnai.entity.enums.DocumentStatus;
import com.learnai.entity.enums.JobType;
import com.learnai.exception.ApiException;
import com.learnai.repository.DocumentRepository;
import com.learnai.repository.JobRepository;
import com.learnai.service.DocumentService;
import com.learnai.service.StorageUsage;
import com.learnai.entity.PageDoc;
import com.learnai.storage.FileStorage;
import com.learnai.util.PageFileName;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.ObjectMapper;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/** Upload, library, page text and chunks, delete (BACKEND.md §9.2). */
@Slf4j
@Service
@RequiredArgsConstructor
public class DocumentServiceImpl implements DocumentService {

    private static final Map<String, String> MIME = Map.of(
            "pdf", "application/pdf",
            "docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "txt", "text/plain",
            "md", "text/markdown");

    private final DocumentRepository documents;
    private final com.learnai.repository.ImageRepository images;
    private final JobRepository jobs;
    private final com.learnai.jobs.JobService jobService;
    private final FileStorage storage;
    private final AppProperties props;
    private final AiServiceClient ai;
    private final AiFeatures features;
    private final JdbcTemplate jdbc;
    private final TransactionTemplate tx;
    private final ObjectMapper json;
    private final com.learnai.repository.PageDocRepository pageDocs;

    @Override
    public UploadResponse upload(UUID userId, MultipartFile file) {
        // Before anything is saved: without the embedding model the ingest job could only fail.
        features.require(AiFeatures.Feature.DOCUMENTS);
        if (file == null || file.isEmpty()) throw ApiException.validation("file", "file is required");
        if (file.getSize() > props.maxUploadMb() * 1024L * 1024L) {
            throw new ApiException(HttpStatus.PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE",
                    "Files can be at most " + props.maxUploadMb() + " MB.");
        }
        String original = file.getOriginalFilename() == null ? "" : file.getOriginalFilename();
        int dot = original.lastIndexOf('.');
        String ext = dot < 0 ? "" : original.substring(dot + 1).toLowerCase(Locale.ROOT);
        String mime = MIME.get(ext);
        if (mime == null) throw unsupported();
        byte[] bytes;
        try {
            bytes = file.getBytes();
        } catch (IOException e) {
            throw ApiException.validation("file", "The file could not be read.");
        }
        if (!sniff(ext, bytes)) throw unsupported();
        String hash = sha256(bytes);
        // A READY copy first: re-indexing an older FAILED one as well would leave two READY copies. Nothing new is
        // stored for either, so the quota is not checked.
        var dup = documents.findFirstByUserIdAndSha256AndStatus(userId, hash, DocumentStatus.READY);
        if (dup.isPresent()) return new UploadResponse(toDto(dup.get()), null, true);
        UploadResponse again = reindexFailed(userId, hash, bytes);
        if (again != null) return again;

        long quota = StorageUsage.fileQuotaBytes(props);
        if (StorageUsage.fileBytes(documents, images, userId) + bytes.length > quota) {
            throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, "QUOTA_EXCEEDED",
                    "Your storage is full. Delete some documents first.");
        }

        UUID id = UUID.randomUUID();
        String path = storage.documentPath(userId, id, ext);
        storage.write(path, bytes);
        try {
            return tx.execute(s -> {
                Document d = documents.saveAndFlush(Document.builder().id(id).userId(userId)
                        .filename(FileStorage.sanitizeFilename(original, ext)).mime(mime).sizeBytes(bytes.length)
                        .sha256(hash).storagePath(path).build());
                Job j = jobs.saveAndFlush(Job.builder().userId(userId).type(JobType.INGEST)
                        .payload(json.createObjectNode().put("documentId", id.toString())).build());
                return new UploadResponse(toDto(d), j.getId(), false);
            });
        } catch (RuntimeException e) {
            storage.deleteDocumentFolder(userId, id);
            throw e;
        }
    }

    @Override
    public PageCopy fromPage(UUID userId, UUID pageId) {
        features.require(AiFeatures.Feature.DOCUMENTS);
        record Snap(String title, String markdown, long revision, Document copy) {}
        Snap snap = tx.execute(s -> {
            PageDoc p = pageDocs.findByIdAndUserId(pageId, userId).orElseThrow(() -> ApiException.notFound("page"));
            String title = p.getTitle() == null || p.getTitle().isBlank() ? "Untitled" : p.getTitle();
            String content = p.getContent() == null ? "" : p.getContent(); // pending proposals are never in it
            if (content.isBlank()) throw ApiException.validation("content", "This page is empty.");
            Document copy = p.getSourceCopyDocumentId() == null ? null
                    : documents.findByIdAndUserId(p.getSourceCopyDocumentId(), userId).orElse(null);
            if (copy != null && p.getSourceCopyRevision() != null && p.getSourceCopyRevision() == p.getRevision()
                    && copy.getStatus() != DocumentStatus.FAILED) {
                return new Snap(title, null, p.getRevision(), copy);
            }
            return new Snap(title, PageMarkdown.export(title, content, PageMarkdown.sourcesToList(content,
                    p.getSources())), p.getRevision(), copy);
        });
        if (snap.markdown() == null) return new PageCopy(toDto(snap.copy()), false);

        byte[] bytes = snap.markdown().getBytes(StandardCharsets.UTF_8);
        if (bytes.length > props.maxUploadMb() * 1024L * 1024L) {
            throw new ApiException(HttpStatus.PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE",
                    "Files can be at most " + props.maxUploadMb() + " MB.");
        }
        Document old = snap.copy();
        long freed = old == null ? 0 : old.getSizeBytes();
        if (StorageUsage.fileBytes(documents, images, userId) - freed + bytes.length > StorageUsage.fileQuotaBytes(props)) {
            throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, "QUOTA_EXCEEDED",
                    "Your storage is full. Delete some documents first.", Map.of("quota", "storage"));
        }
        String filename = FileStorage.sanitizeFilename(PageFileName.of(snap.title(), "md"), "md");
        String hash = sha256(bytes);

        if (old != null) {
            if (old.getStatus() != DocumentStatus.READY && old.getStatus() != DocumentStatus.FAILED) {
                throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This page's document is still being read.",
                        Map.of("currentState", old.getStatus().name()));
            }
            // The same document id, so chats that use it keep it; the ingest job replaces its chunks.
            return tx.execute(s -> {
                if (documents.reopenForCopy(old.getId(), userId, filename, bytes.length, hash) == 0) {
                    throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This page's document is still being read.",
                            Map.of("currentState", "PARSING"));
                }
                storage.write(old.getStoragePath(), bytes); // no job reads it before commit
                Job j = jobs.saveAndFlush(Job.builder().userId(userId).type(JobType.INGEST)
                        .payload(json.createObjectNode().put("documentId", old.getId().toString())).build());
                markCopied(userId, pageId, old.getId(), snap.revision());
                return new PageCopy(toDto(documents.findById(old.getId()).orElseThrow()), false);
            });
        }

        UUID id = UUID.randomUUID();
        String path = storage.documentPath(userId, id, "md");
        storage.write(path, bytes);
        try {
            return tx.execute(s -> {
                Document d = documents.saveAndFlush(Document.builder().id(id).userId(userId).filename(filename)
                        .mime(MIME.get("md")).sizeBytes(bytes.length).sha256(hash).storagePath(path).build());
                Job j = jobs.saveAndFlush(Job.builder().userId(userId).type(JobType.INGEST)
                        .payload(json.createObjectNode().put("documentId", id.toString())).build());
                markCopied(userId, pageId, id, snap.revision());
                return new PageCopy(toDto(d), true);
            });
        } catch (RuntimeException e) {
            storage.deleteDocumentFolder(userId, id);
            throw e;
        }
    }

    /** The page remembers its copy; a page deleted meanwhile keeps nothing (the document stays). */
    private void markCopied(UUID userId, UUID pageId, UUID documentId, long revision) {
        pageDocs.findForUpdate(pageId).filter(p -> userId.equals(p.getUserId())).ifPresent(p -> {
            p.setSourceCopyDocumentId(documentId);
            p.setSourceCopyRevision(revision);
            pageDocs.save(p);
        });
    }

    /**
     * The user's copy of the same file whose indexing failed (Ollama stopped, the embedding model missing) is indexed
     * again with a new ingest job and answered like a fresh upload, instead of being kept FAILED next to a second
     * copy. Null when there is none, or when another upload re-opened it first (that one goes on as before).
     */
    private UploadResponse reindexFailed(UUID userId, String hash, byte[] bytes) {
        Document failed = documents.findFirstByUserIdAndSha256AndStatus(userId, hash, DocumentStatus.FAILED)
                .orElse(null);
        if (failed == null) return null;
        return tx.execute(s -> {
            if (documents.reopenFailed(failed.getId(), userId) == 0) return null;
            // The same bytes (same hash), written again so the job finds the file; no job reads it before commit.
            storage.write(failed.getStoragePath(), bytes);
            Job j = jobs.saveAndFlush(Job.builder().userId(userId).type(JobType.INGEST)
                    .payload(json.createObjectNode().put("documentId", failed.getId().toString())).build());
            return new UploadResponse(toDto(documents.findById(failed.getId()).orElseThrow()), j.getId(), false);
        });
    }

    private static ApiException unsupported() {
        return new ApiException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "UNSUPPORTED_MEDIA_TYPE",
                "Upload a PDF, Word (.docx), text (.txt) or Markdown (.md) file.");
    }

    /** Content sniffing (BACKEND.md §9.2 step 2). */
    static boolean sniff(String ext, byte[] b) {
        return switch (ext) {
            case "pdf" -> b.length > 5 && new String(b, 0, 5, StandardCharsets.US_ASCII).equals("%PDF-");
            case "docx" -> b.length > 4 && b[0] == 'P' && b[1] == 'K' && b[2] == 3 && b[3] == 4 && zipHasWordXml(b);
            case "txt", "md" -> strictUtf8(b);
            default -> false;
        };
    }

    private static boolean zipHasWordXml(byte[] b) {
        try (ZipInputStream z = new ZipInputStream(new ByteArrayInputStream(b))) {
            for (ZipEntry e; (e = z.getNextEntry()) != null; ) {
                if ("word/document.xml".equals(e.getName())) return true;
            }
        } catch (IOException ignored) {
            // not a valid zip
        }
        return false;
    }

    /** No NUL byte and valid UTF-8 (also used by the page import, PageFileServiceImpl). */
    static boolean strictUtf8(byte[] b) {
        for (byte x : b) if (x == 0) return false;
        try {
            StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(b));
            return true;
        } catch (CharacterCodingException e) {
            return false;
        }
    }

    private static String sha256(byte[] b) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(b));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    @Override
    public PageResponse<DocumentDto> list(UUID userId, int page, int size) {
        var p = documents.findByUserIdOrderByCreatedAtDesc(userId,
                PageRequest.of(Math.max(0, page), Math.clamp(size, 1, 100)));
        return PageResponse.of(p, this::toDto);
    }

    @Override
    public DocumentDto get(UUID userId, UUID id) {
        return toDto(own(userId, id));
    }

    @Override
    public Document own(UUID userId, UUID id) {
        return documents.findByIdAndUserId(id, userId).orElseThrow(() -> ApiException.notFound("document"));
    }

    @Override
    public DocumentTextDto text(UUID userId, UUID id, Integer page) {
        Document d = own(userId, id);
        if (d.getStatus() != DocumentStatus.READY) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This document is not ready yet.");
        }
        Integer total = d.getPages();
        int n = page == null ? 1 : page;
        if (total != null && (n < 1 || n > total)) throw ApiException.validation("page", "page is out of range");
        if (total == null && page != null && page != 1) throw ApiException.validation("page", "page is out of range");
        Path f = storage.pageFile(userId, id, n);
        try {
            return new DocumentTextDto(id, total == null ? null : n, Files.readString(f), total);
        } catch (IOException e) {
            throw ApiException.notFound("page text");
        }
    }

    @Override
    public ChunkDto chunk(UUID userId, UUID id, UUID chunkId) {
        own(userId, id);
        ChunkDto c = jdbc.query("""
                        SELECT id, document_id, page, start_char, end_char, text FROM chunks
                         WHERE id = ? AND document_id = ? AND user_id = ? AND source = 'DOC'""",
                rs -> rs.next() ? new ChunkDto(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class),
                        (Integer) rs.getObject(3), rs.getInt(4), rs.getInt(5), rs.getString(6)) : null,
                chunkId, id, userId);
        if (c == null) throw ApiException.notFound("chunk");
        return c;
    }

    @Override
    public void delete(UUID userId, UUID id) {
        Document d = own(userId, id);
        // Stop an ingest that is still running for this document. Before, it kept parsing and embedding, held one
        // of the ingest slots, and could write the deleted document's page texts back to disk.
        for (UUID jobId : jobs.openIngestJobs(userId, id.toString())) {
            try {
                jobService.cancel(userId, jobId);
            } catch (ApiException e) {
                log.debug("ingest job {} finished before it could be cancelled", jobId);
            }
        }
        try {
            ai.deleteDocumentChunks(id);
        } catch (AiServiceException e) {
            log.debug("chunks of {} are removed by the cascade instead", id);
        }
        tx.executeWithoutResult(s -> documents.deleteById(d.getId()));
        storage.deleteDocumentFolder(userId, id);
    }

    @Override
    public DocumentDto toDto(Document d) {
        return new DocumentDto(d.getId(), d.getFilename(), d.getMime(), d.getSizeBytes(), d.getPages(), d.getStatus(),
                d.getError(), d.getChunkCount(), d.getLanguage(), d.getCreatedAt());
    }
}
