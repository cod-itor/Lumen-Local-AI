package com.learnai.service;

import com.learnai.dto.response.ProviderDto;
import com.learnai.entity.ModelProvider;
import tools.jackson.databind.JsonNode;

import java.util.List;
import java.util.UUID;

public interface ProviderService {
    List<ProviderDto> list(UUID userId);

    JsonNode catalog();

    ProviderDto setDefault(UUID userId, UUID providerId);

    ProviderDto create(UUID userId, com.learnai.dto.request.CreateProviderRequest r);

    ProviderDto update(UUID userId, UUID providerId, com.learnai.dto.request.UpdateProviderRequest r);

    void delete(UUID userId, UUID providerId);

    ProviderDto testResult(UUID userId, UUID providerId, com.learnai.dto.request.ProviderTestResultRequest r);

    ProviderDto test(UUID userId, UUID providerId);

    UUID defaultProviderId(UUID userId);

    /** The provider with a profile resolved against the current rules (BACKEND.md §9.5). */
    ModelProvider loadFresh(UUID userId, UUID providerId);

    /**
     * The provider a new turn may use: 404 when it is not the user's; a HOST row while host chat is off → 503
     * FEATURE_UNAVAILABLE (nothing is saved yet); a HOST row follows the host model the AI service serves now.
     */
    ModelProvider forTurn(UUID userId, UUID providerId);

    ProviderDto toDto(ModelProvider p);
}
