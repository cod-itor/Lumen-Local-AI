package com.learnai.service.impl;

import com.learnai.exception.ApiException;
import org.junit.jupiter.api.Test;

import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** Feature 14: the date range of GET /api/metrics/summary. */
class MetricsRangeTest {

    private static final Instant NOW = Instant.parse("2026-12-02T05:00:00Z");

    @Test
    void defaultIsTheLastThirtyDays() {
        var r = MetricsServiceImpl.range(null, null, NOW);
        assertThat(r.to()).isEqualTo(NOW);
        assertThat(r.from()).isEqualTo(Instant.parse("2026-11-02T05:00:00Z"));
    }

    @Test
    void datesCoverWholeDaysAndInstantsAreKept() {
        var r = MetricsServiceImpl.range("2026-11-01", "2026-11-30", NOW);
        assertThat(r.from()).isEqualTo(Instant.parse("2026-11-01T00:00:00Z"));
        assertThat(r.to()).isEqualTo(Instant.parse("2026-12-01T00:00:00Z"));
        var i = MetricsServiceImpl.range("2026-11-01T10:00:00Z", "2026-11-02T10:00:00Z", NOW);
        assertThat(i.from()).isEqualTo(Instant.parse("2026-11-01T10:00:00Z"));
    }

    @Test
    void oneHundredEightyDaysIsTheLongestRange() {
        assertThat(MetricsServiceImpl.range("2026-06-05", "2026-12-01", NOW).from()) // exactly 180 days
                .isEqualTo(Instant.parse("2026-06-05T00:00:00Z"));
        for (String[] bad : new String[][] {{"2026-06-04", "2026-12-01"}, {"2026-12-01", "2026-11-01"},
                {"yesterday", null}, {null, "2026-13-01"}, {"2026-12-02T05:00:00Z", null}}) {
            assertThatThrownBy(() -> MetricsServiceImpl.range(bad[0], bad[1], NOW)).as(String.join(",", bad[0] + "", bad[1] + ""))
                    .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(400));
        }
    }
}
