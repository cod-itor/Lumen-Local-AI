package com.learnai.repository;

import com.learnai.entity.PageVersion;
import com.learnai.entity.enums.PageVersionReason;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface PageVersionRepository extends JpaRepository<PageVersion, UUID> {

    /** A version without its content. */
    interface Summary {
        UUID getId();
        UUID getPageId();
        long getRevision();
        String getTitle();
        int getContentBytes();
        PageVersionReason getReason();
        String getLabel();
        Instant getCreatedAt();
    }

    Page<Summary> findByPageIdOrderByCreatedAtDescRevisionDesc(UUID pageId, Pageable pageable);

    Optional<Summary> findFirstByPageIdOrderByCreatedAtDescRevisionDesc(UUID pageId);

    /** Oldest first, for pruning. */
    List<Summary> findByPageIdOrderByCreatedAtAscRevisionAsc(UUID pageId);

    Optional<PageVersion> findByIdAndPageId(UUID id, UUID pageId);

    boolean existsByPageIdAndGroupIdAndReason(UUID pageId, UUID groupId, PageVersionReason reason);

    @Query("select coalesce(sum(v.contentBytes), 0) from PageVersion v where v.userId = :userId")
    long sumContentBytes(UUID userId);
}
