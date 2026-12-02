package com.learnai.dto.request;

import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/** API_CONTRACT §6.3 message actions. */
public final class MessageRequests {

    private MessageRequests() {}

    /** {@code rating} 1 or -1; {@code reason} at most 500 characters (checked in code points by the service too). */
    public record Rate(@NotNull Integer rating, @Size(max = 500) String reason) {}

    public record Translate(@NotNull @Pattern(regexp = "EN|KM") String target) {}
}
