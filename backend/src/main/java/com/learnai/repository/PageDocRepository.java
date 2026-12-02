package com.learnai.repository;

import com.learnai.entity.PageDoc;
import com.learnai.entity.enums.PageOrigin;
import com.learnai.entity.enums.PageTitleSource;
import com.learnai.entity.enums.TurnStatus;
import jakarta.persistence.LockModeType;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import tools.jackson.databind.JsonNode;

import java.time.Instant;
import java.util.Collection;
import java.util.Optional;
import java.util.UUID;

public interface PageDocRepository extends JpaRepository<PageDoc, UUID> {

    /** One row of the page list: everything but the content (API_CONTRACT §6.13). */
    interface SummaryRow {
        UUID getId();
        String getTitle();
        PageTitleSource getTitleSource();
        PageOrigin getOrigin();
        UUID getChatId();
        String getChatTitle();
        UUID getSourceDocumentId();
        UUID getSourceMessageId();
        String getSourceFilename();
        long getRevision();
        int getContentBytes();
        int getWordCount();
        JsonNode getWriting();
        Long getPendingProposals();
        Long getOpenTurns();
        Instant getCreatedAt();
        Instant getUpdatedAt();
        UUID getSourceCopyDocumentId();
        Long getSourceCopyRevision();
    }

    String SUMMARY = """
            select p.id as id, p.title as title, p.titleSource as titleSource, p.origin as origin, p.chatId as chatId,
                   c.title as chatTitle, p.sourceDocumentId as sourceDocumentId, p.sourceMessageId as sourceMessageId,
                   p.sourceFilename as sourceFilename, p.revision as revision, p.contentBytes as contentBytes,
                   p.wordCount as wordCount, p.writing as writing,
                   (select count(pp) from PageProposal pp where pp.pageId = p.id
                       and pp.status = com.learnai.entity.enums.ProposalStatus.PENDING) as pendingProposals,
                   (select count(t) from HarnessTurn t where t.lockKey = concat('page:', cast(p.id as String))
                       and t.status in :open) as openTurns,
                   p.createdAt as createdAt, p.updatedAt as updatedAt,
                   p.sourceCopyDocumentId as sourceCopyDocumentId, p.sourceCopyRevision as sourceCopyRevision
              from PageDoc p left join Chat c on c.id = p.chatId
             where p.userId = :userId and lower(p.title) like :q escape '!' and p.origin in :origins""";

    /** {@code q} is a lower-case LIKE pattern with '!' as the escape character. */
    @Query(value = SUMMARY + " order by p.updatedAt desc",
            countQuery = "select count(p) from PageDoc p where p.userId = :userId "
                    + "and lower(p.title) like :q escape '!' and p.origin in :origins")
    Page<SummaryRow> list(UUID userId, String q, Collection<PageOrigin> origins, Collection<TurnStatus> open,
                          Pageable pageable);

    @Query(value = SUMMARY + " and p.chatId = :chatId order by p.updatedAt desc",
            countQuery = "select count(p) from PageDoc p where p.userId = :userId and p.chatId = :chatId "
                    + "and lower(p.title) like :q escape '!' and p.origin in :origins")
    Page<SummaryRow> listForChat(UUID userId, UUID chatId, String q, Collection<PageOrigin> origins,
                                 Collection<TurnStatus> open, Pageable pageable);

    Optional<PageDoc> findByIdAndUserId(UUID id, UUID userId);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select p from PageDoc p where p.id = :id")
    Optional<PageDoc> findForUpdate(UUID id);

    long countByUserId(UUID userId);

    @Query("select coalesce(sum(p.contentBytes), 0) from PageDoc p where p.userId = :userId")
    long sumContentBytes(UUID userId);

    /** Locks the user's row, so two creates of one account check the page count and quota one after the other. */
    @Query(value = "SELECT id FROM users WHERE id = :userId FOR UPDATE", nativeQuery = true)
    Optional<UUID> lockUser(UUID userId);
}
