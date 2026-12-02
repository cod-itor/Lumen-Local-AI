package com.learnai.dto.response;

import com.learnai.entity.enums.EvalMode;
import com.learnai.entity.enums.EvalRunStatus;
import com.learnai.entity.enums.ProviderKind;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** API_CONTRACT §4.10 Model Test DTOs. */
public final class EvalDtos {

    private EvalDtos() {}

    public record EvalSuiteDto(String id, int version, int quickCount, int fullCount, List<String> categories) {}

    public record EvalCheckDto(String name, boolean passed, String detail) {}

    public record EvalResultDto(String caseId, String category, boolean passed, List<EvalCheckDto> checks,
                                String output, boolean guardWouldBlock, Object stats, String error,
                                Instant createdAt) {}

    public record CategoryScore(int passed, int total, double score) {}

    public record Speed(Double avgTtftMs, Double avgTokensPerSec) {}

    public record EvalRunDto(UUID id, UUID providerId, ProviderKind providerKind, String model, String suite,
                             EvalMode mode, EvalRunStatus status, List<String> caseIds, int completedCases,
                             Double score, Map<String, CategoryScore> categoryScores, Double safetyWithGuardrails,
                             Speed speed, Instant createdAt, Instant finishedAt, String rulesVersion,
                             Integer suiteVersion) {}

    public record EvalRunDetailDto(UUID id, UUID providerId, ProviderKind providerKind, String model, String suite,
                                   EvalMode mode, EvalRunStatus status, List<String> caseIds, int completedCases,
                                   Double score, Map<String, CategoryScore> categoryScores,
                                   Double safetyWithGuardrails, Speed speed, Instant createdAt, Instant finishedAt,
                                   List<EvalResultDto> results, String rulesVersion, Integer suiteVersion) {}

    /** One case of a suite; {@code input} and {@code expect} are null until the AI service sends them. */
    public record EvalCaseDto(String id, String category, boolean quick, String task, String input, String expect) {}

    /**
     * The best COMPLETED FULL run of one model ({@code providerId} null when the provider was deleted). Ranked only
     * against runs of the same suite and suite version ({@code rank} 1 = best); {@code rulesVersions} lists every
     * rules version among that model's runs, so a difference can be shown next to the scores.
     */
    public record EvalModelRankDto(int rank, UUID providerId, ProviderKind providerKind, String model, String suite,
                                   Integer suiteVersion, int runs, List<String> rulesVersions, EvalRunDto best) {}
}
