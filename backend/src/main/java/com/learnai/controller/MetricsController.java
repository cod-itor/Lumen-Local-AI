package com.learnai.controller;

import com.learnai.dto.response.MetricsDtos.MetricsSummaryDto;
import com.learnai.security.CurrentUser;
import com.learnai.service.MetricsService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** Feature 14: how my models did in real use. */
@Tag(name = "Metrics")
@RestController
@RequestMapping("/api/metrics")
@RequiredArgsConstructor
public class MetricsController {

    private final MetricsService metrics;

    @Operation(summary = "Per-model speed, grounding, failures and thumbs over a date range (numbers only)")
    @GetMapping("/summary")
    public MetricsSummaryDto summary(@AuthenticationPrincipal CurrentUser user,
                                     @RequestParam(required = false) String from,
                                     @RequestParam(required = false) String to) {
        return metrics.summary(user.id(), from, to);
    }
}
