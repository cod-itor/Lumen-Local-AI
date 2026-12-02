package com.learnai.repository;

import com.learnai.entity.Document;
import com.learnai.entity.enums.DocumentStatus;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface DocumentRepository extends JpaRepository<Document, UUID> {

    Page<Document> findByUserIdOrderByCreatedAtDesc(UUID userId, Pageable pageable);

    Optional<Document> findByIdAndUserId(UUID id, UUID userId);

    Optional<Document> findFirstByUserIdAndSha256AndStatus(UUID userId, String sha256, DocumentStatus status);

    List<Document> findByUserIdAndIdIn(UUID userId, Collection<UUID> ids);

    @Query("select coalesce(sum(d.sizeBytes), 0) from Document d where d.userId = :userId")
    long totalBytes(UUID userId);

    @Modifying
    @Query(value = """
            UPDATE documents SET status = 'FAILED', error = :error, updated_at = now()
             WHERE id = :id AND status IN ('UPLOADED', 'PARSING', 'EMBEDDING')""", nativeQuery = true)
    int failIfOpen(UUID id, String error);

    /** A FAILED document back to UPLOADED for a new ingest; 0 when it is not FAILED any more (or not the user's). */
    @Modifying
    @Query(value = """
            UPDATE documents SET status = 'UPLOADED', error = NULL, updated_at = now()
             WHERE id = :id AND user_id = :userId AND status = 'FAILED'""", nativeQuery = true)
    int reopenFailed(UUID id, UUID userId);

    /** A page's copy gets the page's new text: indexed again unless an ingest is already running. */
    @Modifying
    @Query(value = """
            UPDATE documents SET status = 'UPLOADED', error = NULL, pages = NULL, language = NULL,
                   filename = :filename, size_bytes = :sizeBytes, sha256 = :sha256, updated_at = now()
             WHERE id = :id AND user_id = :userId AND status IN ('READY', 'FAILED')""", nativeQuery = true)
    int reopenForCopy(UUID id, UUID userId, String filename, long sizeBytes, String sha256);
}
