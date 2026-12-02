package com.learnai.repository;

import com.learnai.entity.PageProposal;
import com.learnai.entity.enums.ProposalStatus;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.UUID;

public interface PageProposalRepository extends JpaRepository<PageProposal, UUID> {

    List<PageProposal> findByPageIdAndStatusInOrderByCreatedAtAsc(UUID pageId, Collection<ProposalStatus> statuses);

    List<PageProposal> findByPageIdAndIdIn(UUID pageId, Collection<UUID> ids);

    long countByPageIdAndStatus(UUID pageId, ProposalStatus status);

    /** R3: a proposal of another group is still waiting. */
    boolean existsByPageIdAndStatusAndGroupIdNot(UUID pageId, ProposalStatus status, UUID groupId);

    long countByPageIdAndGroupIdAndStatus(UUID pageId, UUID groupId, ProposalStatus status);

    /** Restore: every PENDING proposal of the page becomes STALE. */
    @Modifying(flushAutomatically = true)
    @Query("""
            update PageProposal p set p.status = com.learnai.entity.enums.ProposalStatus.STALE
             where p.pageId = :pageId and p.status = com.learnai.entity.enums.ProposalStatus.PENDING""")
    int markPendingStale(UUID pageId);

    /** Housekeeping: decided proposals older than the cutoff. */
    @Modifying
    @Query(value = "DELETE FROM page_proposals WHERE status IN ('ACCEPTED', 'REJECTED', 'STALE') "
            + "AND created_at < :cutoff", nativeQuery = true)
    int deleteDecidedBefore(Instant cutoff);
}
