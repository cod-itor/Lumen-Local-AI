package com.learnai.dto.response;

import com.learnai.entity.enums.ContentStatus;
import com.learnai.entity.enums.LearningPathState;
import com.learnai.entity.enums.StepStatus;
import tools.jackson.databind.JsonNode;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/** API_CONTRACT §4.9. */
public final class LearningDtos {

    private LearningDtos() {}

    public record LearningStepDto(UUID id, int position, String title, String summary, JsonNode objectives,
                                  String content, ContentStatus contentStatus, StepStatus status, Float bestScore) {}

    public record Progress(int done, int total) {}

    public record LearningPathDto(UUID id, String goal, LearningPathState state, String nextAction,
                                  JsonNode interview, JsonNode plan, List<LearningStepDto> steps, Progress progress,
                                  Instant createdAt, Instant updatedAt) {}

    public record QuizQuestionDto(int index, String question, List<String> options) {}

    public record QuizDto(UUID id, UUID stepId, List<QuizQuestionDto> questions, Instant createdAt) {}

    public record QuizItemResult(int index, Integer selected, int correctIndex, boolean correct, String explanation,
                                 String evidence) {}

    public record QuizResultDto(UUID quizId, double score, boolean passed, List<QuizItemResult> results,
                                LearningStepDto step, LearningStepDto nextStep) {}

    /** {@code GET /api/learning-paths/{id}/mistakes}: wrong answers of submitted attempts, step order. */
    public record MistakesDto(UUID pathId, List<MistakeDto> items) {}

    public record MistakeDto(UUID quizId, UUID stepId, int stepPosition, String stepTitle, String question,
                             List<String> options, Integer chosenIndex, int answerIndex, String explanation,
                             String evidence, Instant attemptedAt) {}

    /** {@code GET /api/learning/stats}: a study day is a day (in the account's time zone) with a quiz attempt. */
    public record LearningStatsDto(String timezone, int streakDays, List<String> activeDays, int quizzesPassedThisWeek,
                                   List<WeakStepDto> weakSteps) {}

    public record WeakStepDto(UUID pathId, String pathTitle, UUID stepId, String stepTitle, float bestScore) {}
}
