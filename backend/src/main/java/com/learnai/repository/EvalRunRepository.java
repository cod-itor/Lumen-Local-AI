package com.learnai.repository;

import com.learnai.entity.EvalRun;
import jakarta.persistence.LockModeType;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;

import java.util.Optional;
import java.util.UUID;

public interface EvalRunRepository extends JpaRepository<EvalRun, UUID> {

    Optional<EvalRun> findByIdAndUserId(UUID id, UUID userId);

    Page<EvalRun> findByUserIdOrderByCreatedAtDesc(UUID userId, Pageable page);

    java.util.List<EvalRun> findByUserIdAndModeAndStatus(UUID userId, com.learnai.entity.enums.EvalMode mode,
                                                         com.learnai.entity.enums.EvalRunStatus status);

    Page<EvalRun> findByUserIdAndProviderIdOrderByCreatedAtDesc(UUID userId, UUID providerId, Pageable page);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select r from EvalRun r where r.id = :id")
    Optional<EvalRun> findForUpdate(UUID id);

    /** The run's suite id only: the run itself is not loaded, so a later {@link #findForUpdate} reads it fresh. */
    @Query("select r.suite from EvalRun r where r.id = :id and r.userId = :userId")
    Optional<String> findSuite(UUID id, UUID userId);
}
