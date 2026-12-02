package com.learnai.dto.response;

import java.util.UUID;

/** {@code POST /api/messages/{id}/translate} (API_CONTRACT §6.3). */
public record TranslationDto(UUID messageId, String target, String text) {}
