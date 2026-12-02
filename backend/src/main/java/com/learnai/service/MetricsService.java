package com.learnai.service;

import com.learnai.dto.response.MetricsDtos.MetricsSummaryDto;

import java.util.UUID;

/** Feature 14: how the person's models did in real use. */
public interface MetricsService {

    /** {@code from} / {@code to}: ISO instants or dates (UTC), null for the last 30 days; at most 180 days. */
    MetricsSummaryDto summary(UUID userId, String from, String to);
}
