package com.learnai.dto.response;

/**
 * {@code GET /api/users/me/usage}: stored bytes (files plus page text) against the two quotas together, and counts.
 */
public record UsageDto(long storageBytes, long storageLimitBytes, long chats, long documents, long images, long pages,
                       long learningPaths) {}
