package com.learnai.repository;

import com.learnai.entity.QuizAttempt;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.UUID;

public interface QuizAttemptRepository extends JpaRepository<QuizAttempt, UUID> {

    boolean existsByQuizId(UUID quizId);

    List<QuizAttempt> findByUserIdAndQuizIdIn(UUID userId, java.util.Collection<UUID> quizIds);

    List<QuizAttempt> findByUserId(UUID userId);
}
