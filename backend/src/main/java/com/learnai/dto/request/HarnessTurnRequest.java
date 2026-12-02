package com.learnai.dto.request;

import com.learnai.entity.enums.OutputLanguage;
import com.learnai.entity.enums.Task;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

import java.util.Map;
import java.util.UUID;

/** API_CONTRACT §4.6 HarnessTurnRequest. */
public record HarnessTurnRequest(
        @NotNull Task task,
        @NotNull UUID providerId,
        UUID chatId,
        @Size(max = 4000) String content,
        UUID parentId,
        UUID regenerateOf,
        UUID editOf,
        UUID answerOf,
        Boolean webSearch,
        OutputLanguage outputLanguage,
        @Valid Target target,
        Map<String, Object> taskInput,
        @Valid Page page) {

    /** Without the page link (absent = mode AUTO). */
    public HarnessTurnRequest(Task task, UUID providerId, UUID chatId, String content, UUID parentId,
                              UUID regenerateOf, UUID editOf, UUID answerOf, Boolean webSearch,
                              OutputLanguage outputLanguage, Target target, Map<String, Object> taskInput) {
        this(task, providerId, chatId, content, parentId, regenerateOf, editOf, answerOf, webSearch, outputLanguage,
                target, taskInput, null);
    }

    public record Target(@NotNull String type, @NotNull UUID id) {}

    /**
     * MESSAGE, CHAT tab: how this message may relate to a page (§6.13 "Chat link"). EDIT needs the pageId.
     * {@code section}: the section the person picked (0 = text before the first {@code ## }, first {@code ## } = 1).
     */
    public record Page(@NotNull @Pattern(regexp = "AUTO|NEVER|EDIT") String mode, UUID pageId,
                       Boolean hasSelection, @Min(0) Integer cursorSection, @Min(0) Integer section) {}
}
