package com.learnai.repository;

import com.learnai.entity.LearningStep;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

import java.util.List;
import java.util.UUID;

public interface LearningStepRepository extends JpaRepository<LearningStep, UUID> {

    List<LearningStep> findByPathIdOrderByPosition(UUID pathId);

    /** Attempted steps of the user's paths that are not perfect yet, lowest best score first. */
    @Query("""
            select s from LearningStep s, LearningPath p where s.pathId = p.id and p.userId = :userId
            and s.bestScore is not null and s.bestScore < 1 order by s.bestScore asc, p.updatedAt desc, s.position asc""")
    List<LearningStep> findWeakSteps(UUID userId, Pageable page);

    /** Quizzes and attempts go with the steps (ON DELETE CASCADE). */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = "DELETE FROM learning_steps WHERE path_id = :pathId", nativeQuery = true)
    int deleteByPathId(UUID pathId);
}
