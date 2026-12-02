package com.learnai.dto.response;

import com.learnai.entity.enums.PageOrigin;
import com.learnai.entity.enums.PageTitleSource;
import com.learnai.entity.enums.PageVersionReason;
import com.learnai.entity.enums.ProposalJoin;
import com.learnai.entity.enums.ProposalKind;
import com.learnai.entity.enums.ProposalStatus;
import tools.jackson.databind.JsonNode;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/** API_CONTRACT §4.13. */
public final class PageDtos {

    private PageDtos() {}

    public record Progress(int ready, int total) {}

    public record Part(int index, int total) {}

    public record PageSummaryDto(UUID id, String title, PageTitleSource titleSource, PageOrigin origin, UUID chatId,
                                 String chatTitle, UUID sourceDocumentId, UUID sourceMessageId,
                                 String sourceFilename, long revision, int contentBytes, int wordCount,
                                 long pendingProposals, Progress writingProgress, boolean aiBusy, Instant createdAt,
                                 Instant updatedAt, DocumentCopy documentCopy) {}

    public record PageLimitsShort(int maxContentBytes, int maxVersions, int maxPendingProposals) {}

    /** PageSummaryDto plus content, sources, writing, proposals (PENDING and STALE) and limits. */
    public record PageDto(UUID id, String title, PageTitleSource titleSource, PageOrigin origin, UUID chatId,
                          String chatTitle, UUID sourceDocumentId, UUID sourceMessageId, String sourceFilename,
                          long revision, int contentBytes, int wordCount, long pendingProposals,
                          Progress writingProgress, boolean aiBusy, Instant createdAt, Instant updatedAt,
                          String content, JsonNode sources, JsonNode writing, List<PageProposalDto> proposals,
                          PageLimitsShort limits, DocumentCopy documentCopy) {}

    /** The page's copy in Documents: which document, the page revision it holds, and whether that is the current one. */
    public record DocumentCopy(UUID documentId, long revision, boolean upToDate) {}

    public record PageProposalDto(UUID id, UUID pageId, UUID groupId, UUID turnId, UUID messageId, ProposalKind kind,
                                  String op, String tone, String instruction, JsonNode anchor, Part part,
                                  String sectionId, String text, String title, ProposalJoin join,
                                  boolean autoAccept, ProposalStatus status, JsonNode warnings, String model,
                                  Instant createdAt, Instant resolvedAt) {}

    public record PageSaveResult(UUID id, long revision, int contentBytes, Instant updatedAt, boolean versionCreated,
                                 boolean historyFull) {}

    public record PageVersionSummaryDto(UUID id, UUID pageId, long revision, String title, int contentBytes,
                                        PageVersionReason reason, String label, Instant createdAt) {}

    public record PageVersionDto(UUID id, UUID pageId, long revision, String title, int contentBytes,
                                 PageVersionReason reason, String label, Instant createdAt, String content) {}

    /** {@code ai} stays null until the page turns exist (stage 2). */
    public record PageLimits(int maxContentBytes, int maxPages, int maxVersions, int maxPendingProposals,
                             JsonNode ai) {}

    /** POST versions: the version and whether it was written now (201) or already stored (200). */
    public record VersionResult(PageVersionSummaryDto version, boolean created) {}
}
