package com.learnai.dto.request;

import com.learnai.entity.enums.PageTitleSource;
import com.learnai.entity.enums.PageVersionReason;
import com.learnai.entity.enums.ProposalStatus;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import tools.jackson.databind.JsonNode;

import java.util.List;
import java.util.UUID;

/** API_CONTRACT §6.13 request bodies. Titles, content and sources are checked in PageServiceImpl (save rules). */
public final class PageRequests {

    private PageRequests() {}

    public record CreatePage(String title, String content, Integer wordCount, JsonNode sources, UUID chatId,
                             UUID sourceDocumentId, UUID sourceMessageId, UUID copyOf, UUID translationOf) {}

    public record Resolve(@NotNull UUID id, @NotNull ProposalStatus outcome) {}

    public record SavePage(Long expectedRevision, String title, PageTitleSource titleSource, String content,
                           Integer wordCount, JsonNode sources, Boolean force,
                           @Valid @Size(max = 50) List<@NotNull Resolve> resolve) {}

    public record CreateVersion(PageVersionReason reason, @Size(max = 80) String label, String title,
                                String content) {}

    public record Restore(@NotNull Long expectedRevision) {}

    /** {@code POST /api/pages/{id}/writing}; 1-2000 characters, checked in code points by the service. */
    public record StartWriting(@NotNull String brief) {}

    public record Rename(@NotNull String id, @NotNull String title) {}

    /** {@code PATCH /api/pages/{id}/writing}. */
    public record EditWriting(@Size(max = 100) List<@NotNull String> skip,
                              @Valid @Size(max = 100) List<@NotNull Rename> rename, Boolean useTemplate,
                              Boolean clear) {}

    /**
     * {@code POST /api/pages/{id}/translate}: text 1-6000, target EN or KM. {@code preview: true} answers the text
     * only; otherwise anchor (RANGE), groupId and optional part are required. Shapes are checked by the service.
     */
    public record TranslatePage(@NotNull String text, @NotNull @jakarta.validation.constraints.Pattern(
            regexp = "EN|KM") String target, JsonNode anchor, UUID groupId, JsonNode part, Boolean preview) {}
}
