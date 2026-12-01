package com.learnai.dto.request;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

import java.util.List;

/** PATCH /api/rules: the full list of rule ids to switch off (an empty list turns everything back on). */
public record UpdateRulesRequest(
        @NotNull(message = "disabled is required")
        @Size(max = 500, message = "disabled has too many ids")
        List<@NotBlank @Size(max = 100) String> disabled) {
}
