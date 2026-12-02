package com.learnai.dto.response;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.learnai.entity.enums.GenerationSide;
import com.learnai.entity.enums.ProviderKind;
import com.learnai.entity.enums.ProviderStatus;
import tools.jackson.databind.JsonNode;

import java.time.Instant;
import java.util.UUID;

/**
 * API_CONTRACT §4 ProviderDto. {@code available}: false for an automatic HOST row whose model is no longer installed
 * on the host (kept because turns or Model Test runs used it); such a row cannot answer.
 */
public record ProviderDto(UUID id, String name, ProviderKind kind, GenerationSide generation, String baseUrl,
                          String model, boolean hasApiKey, @JsonProperty("isDefault") boolean isDefault,
                          ProviderStatus status, Instant lastTestedAt, String lastTestMessage, JsonNode modelProfile,
                          Features features, Instant createdAt, boolean available) {

    public record Features(boolean chat, boolean documents, boolean webSearch, boolean learning, boolean images) {}
}
