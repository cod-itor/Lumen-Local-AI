package com.learnai.dto.response;

import java.time.Instant;
import java.util.List;

/** {@code GET /api/metrics/summary}: how each model did in real use. Numbers only, never message text. */
public final class MetricsDtos {

    private MetricsDtos() {}

    public record Pipelines(long CHAT, long RAG, long WEB) {}

    /** {@code checked} = grounded + partial + ungrounded (answers the grounding check judged). */
    public record Grounding(long checked, long grounded, long partial, long ungrounded) {}

    public record Feedback(long up, long down) {}

    public record ModelUsageDto(String model, String providerKind, long turns, Double avgTokensPerSec,
                                Double avgTtftMs, Pipelines pipelines, Grounding grounding, long abstained,
                                long structuredRetries, long failed, long guardActed, Feedback feedback) {}

    public record MetricsSummaryDto(Instant from, Instant to, List<ModelUsageDto> models) {}
}
