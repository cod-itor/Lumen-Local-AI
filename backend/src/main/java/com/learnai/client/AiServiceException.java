package com.learnai.client;

import com.learnai.exception.ApiException;
import lombok.Getter;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.JsonNode;

import java.util.Map;

/** An AI service failure mapped to an API error (BACKEND.md §8). */
@Getter
public class AiServiceException extends ApiException {

    private final boolean retryable;

    public AiServiceException(HttpStatus status, String code, String message, boolean retryable) {
        this(status, code, message, retryable, null);
    }

    /** `details` goes into the API error body as is (only `{feature, reason}` of a feature refusal is kept from the AI). */
    public AiServiceException(HttpStatus status, String code, String message, boolean retryable,
                              Map<String, Object> details) {
        super(status, code, message, details);
        this.retryable = retryable;
    }

    /** `details.feature` of an AI error body or SSE `error` event, or null. */
    public static String feature(JsonNode error) {
        JsonNode f = error == null ? null : error.path("details").path("feature");
        return f != null && f.isString() ? f.asString() : null;
    }

    /**
     * The part of an AI error's `details` that is passed on: `feature` and `reason` of a feature refusal, nothing else
     * (shared rules, Amendment 1). A missing or unknown reason is `notInstalled`, as in {@link AiFeatures#details}.
     * Null when there is no feature.
     */
    public static Map<String, Object> details(JsonNode error) {
        String feature = feature(error);
        return feature == null ? null : AiFeatures.details(feature, error.path("details").path("reason").asString(null));
    }

    /** The feature of a refusal by the AI service (`details.feature`), or null. */
    public String feature() {
        return getDetails() != null && getDetails().get("feature") instanceof String f ? f : null;
    }

    /** The reason of a refusal by the AI service (`details.reason`: notInstalled | notRunning), or null. */
    public String reason() {
        return getDetails() != null && getDetails().get("reason") instanceof String r ? r : null;
    }

    public static AiServiceException unavailable() {
        return new AiServiceException(HttpStatus.SERVICE_UNAVAILABLE, "AI_SERVICE_UNAVAILABLE",
                "The AI service is not available right now.", true);
    }

    public static AiServiceException timeout() {
        return new AiServiceException(HttpStatus.GATEWAY_TIMEOUT, "AI_TIMEOUT", "The AI service took too long.", true);
    }
}
