package com.learnai.service.impl;

import com.learnai.dto.response.MetricsDtos.Feedback;
import com.learnai.dto.response.MetricsDtos.Grounding;
import com.learnai.dto.response.MetricsDtos.MetricsSummaryDto;
import com.learnai.dto.response.MetricsDtos.ModelUsageDto;
import com.learnai.dto.response.MetricsDtos.Pipelines;
import com.learnai.exception.ApiException;
import com.learnai.repository.FeedbackRepository;
import com.learnai.repository.FeedbackRepository.ModelThumbs;
import com.learnai.repository.TurnMetricsRepository;
import com.learnai.repository.TurnMetricsRepository.ModelUsage;
import com.learnai.service.MetricsService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** One grouped query over turn_metrics and one over feedback, both filtered by the user; Model Test turns left out. */
@Service
@RequiredArgsConstructor
public class MetricsServiceImpl implements MetricsService {

    static final Duration DEFAULT_RANGE = Duration.ofDays(30);
    static final Duration MAX_RANGE = Duration.ofDays(180);

    private final TurnMetricsRepository metrics;
    private final FeedbackRepository feedback;

    record Range(Instant from, Instant to) {}

    @Override
    @Transactional(readOnly = true)
    public MetricsSummaryDto summary(UUID userId, String from, String to) {
        Range r = range(from, to, Instant.now());
        return new MetricsSummaryDto(r.from(), r.to(),
                merge(metrics.usageByModel(userId, r.from(), r.to()), feedback.thumbsByModel(userId, r.from(), r.to())));
    }

    /** Default: the last 30 days up to now. A bad value, {@code from} after {@code to} or over 180 days: 400. */
    static Range range(String from, String to, Instant now) {
        Instant t = to == null || to.isBlank() ? now : parse("to", to, true);
        Instant f = from == null || from.isBlank() ? t.minus(DEFAULT_RANGE) : parse("from", from, false);
        if (!f.isBefore(t)) throw ApiException.validation("from", "from must be before to");
        if (Duration.between(f, t).compareTo(MAX_RANGE) > 0) {
            throw ApiException.validation("from", "The longest range is 180 days.");
        }
        return new Range(f, t);
    }

    /** An instant, or a date: {@code from} at its start, {@code to} at its end (both UTC). */
    private static Instant parse(String field, String v, boolean end) {
        try {
            return Instant.parse(v);
        } catch (DateTimeParseException e) {
            try {
                LocalDate d = LocalDate.parse(v);
                return (end ? d.plusDays(1) : d).atStartOfDay(ZoneOffset.UTC).toInstant();
            } catch (DateTimeParseException e2) {
                throw ApiException.validation(field, field + " is an ISO date or instant");
            }
        }
    }

    /** One row per model and provider kind; a model with thumbs but no metrics in the range gets a row with 0 turns. */
    static List<ModelUsageDto> merge(List<ModelUsage> usage, List<ModelThumbs> thumbs) {
        Map<String, Feedback> fb = new LinkedHashMap<>();
        for (ModelThumbs t : thumbs) {
            fb.put(t.getModel() + "\u0000" + t.getProviderKind(), new Feedback(t.getUp(), t.getDown()));
        }
        List<ModelUsageDto> out = new ArrayList<>();
        for (ModelUsage u : usage) {
            Feedback f = fb.remove(u.getModel() + "\u0000" + u.getProviderKind());
            out.add(new ModelUsageDto(u.getModel(), u.getProviderKind(), u.getTurns(), u.getAvgTokensPerSec(),
                    u.getAvgTtftMs(), new Pipelines(u.getChat(), u.getRag(), u.getWeb()),
                    new Grounding(u.getGrounded() + u.getPartial() + u.getUngrounded(), u.getGrounded(),
                            u.getPartial(), u.getUngrounded()),
                    u.getAbstained(), u.getStructuredRetries(), u.getFailed(), u.getGuardActed(),
                    f == null ? new Feedback(0, 0) : f));
        }
        for (ModelThumbs t : thumbs) {
            if (!fb.containsKey(t.getModel() + "\u0000" + t.getProviderKind())) continue;
            out.add(new ModelUsageDto(t.getModel(), t.getProviderKind(), 0, null, null, new Pipelines(0, 0, 0),
                    new Grounding(0, 0, 0, 0), 0, 0, 0, 0, new Feedback(t.getUp(), t.getDown())));
        }
        return out;
    }
}
