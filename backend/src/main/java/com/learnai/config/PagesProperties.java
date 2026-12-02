package com.learnai.config;

import jakarta.validation.constraints.Min;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.validation.annotation.Validated;

/** Page limits ({@code app.pages.*}, API_CONTRACT §6.13 "Limits"). */
@Validated
@ConfigurationProperties("app.pages")
public record PagesProperties(
        @Min(1) int maxContentKb,
        @Min(1) int maxPerUser,
        @Min(1) int maxVersions,
        @Min(1) int quotaMb,
        @Min(0) int autoSnapshotMinutes,
        @Min(1) int maxPendingProposals) {

    public int maxContentBytes() {
        return maxContentKb * 1024;
    }

    public long quotaBytes() {
        return quotaMb * 1024L * 1024L;
    }
}
