package com.learnai.repository;

import com.learnai.entity.ModelProvider;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface ModelProviderRepository extends JpaRepository<ModelProvider, UUID> {

    List<ModelProvider> findByUserIdOrderByCreatedAtAsc(UUID userId);

    Optional<ModelProvider> findByIdAndUserId(UUID id, UUID userId);

    /**
     * Whether any turn or Model Test run used this row: an automatic HOST row of a model that was removed from the
     * computer is then kept (shown as not available) instead of deleted.
     */
    @Query(value = "select exists(select 1 from harness_turns where provider_id = :id)"
            + " or exists(select 1 from eval_runs where provider_id = :id)", nativeQuery = true)
    boolean hasHistory(UUID id);

    Optional<ModelProvider> findByUserIdAndDefaultProviderTrue(UUID userId);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update ModelProvider p set p.defaultProvider = false where p.userId = :userId and p.defaultProvider = true")
    int clearDefault(UUID userId);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select p from ModelProvider p where p.id = :id")
    Optional<ModelProvider> findForUpdate(UUID id);

    /** First key of {@link #lockUser}; the two-int key space is apart from Flyway's one-bigint lock. */
    int USER_LOCK_SPACE = 0x4C505256;

    /**
     * The user's provider lock, held until the transaction ends. Every transaction that adds a row or moves the
     * default takes it first and only then reads the rows, so two of them run one after the other and the second
     * sees what the first committed. A row lock cannot do this under READ COMMITTED: it locks only the rows its
     * snapshot sees, not a row another transaction is inserting, and there are no rows at all for a new user.
     */
    @Query(value = "select 1 from pg_advisory_xact_lock(" + USER_LOCK_SPACE + ", hashtext(cast(:userId as text)))",
            nativeQuery = true)
    Integer lockUser(UUID userId);
}
