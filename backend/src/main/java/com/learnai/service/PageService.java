package com.learnai.service;

import com.learnai.dto.request.PageRequests;
import com.learnai.dto.response.PageDtos.PageDto;
import com.learnai.dto.response.PageDtos.PageLimits;
import com.learnai.dto.response.PageDtos.PageSaveResult;
import com.learnai.dto.response.PageDtos.PageSummaryDto;
import com.learnai.dto.response.PageDtos.PageVersionDto;
import com.learnai.dto.response.PageDtos.PageVersionSummaryDto;
import com.learnai.dto.response.PageDtos.VersionResult;
import com.learnai.dto.response.PageResponse;

import java.util.UUID;

/** Pages (API_CONTRACT §4.13, §6.13). Every call is scoped to the owner; another person's page is 404. */
public interface PageService {

    /** {@code origins}: only pages made these ways; null or empty = every origin. */
    PageResponse<PageSummaryDto> list(UUID userId, String q, UUID chatId,
                                      java.util.Collection<com.learnai.entity.enums.PageOrigin> origins, int page, int size);

    PageDto create(UUID userId, PageRequests.CreatePage request);

    PageDto get(UUID userId, UUID pageId);

    PageSaveResult save(UUID userId, UUID pageId, PageRequests.SavePage request);

    void delete(UUID userId, UUID pageId, Long expectedRevision);

    PageLimits limits(UUID userId);

    PageResponse<PageVersionSummaryDto> versions(UUID userId, UUID pageId, int page, int size);

    PageVersionDto version(UUID userId, UUID pageId, UUID versionId);

    VersionResult createVersion(UUID userId, UUID pageId, PageRequests.CreateVersion request);

    PageDto restore(UUID userId, UUID pageId, UUID versionId, PageRequests.Restore request);

    /** Whether the account may get one more page (page count and page storage); used by the chat link (stage 2). */
    boolean canCreate(UUID userId);

    /**
     * A page opened by a chat answer (origin CHAT, §6.13 "Chat link"), joining the caller's transaction so the page
     * and the assistant message are saved together. 429 QUOTA_EXCEEDED when the account is full.
     */
    UUID createForChat(UUID userId, UUID chatId, tools.jackson.databind.JsonNode plan, String request);

    /**
     * A chat's "make me a document" of an earlier answer: a MESSAGE page from that answer (origin MESSAGE, its
     * model-language text, its sources), in the caller's transaction. The message must be a COMPLETE or STOPPED
     * assistant message of {@code chatId}; otherwise 500 INTERNAL_ERROR.
     */
    UUID createFromMessage(UUID userId, UUID chatId, UUID messageId, String title);

    /**
     * "Make me a document with everything in this chat": one MESSAGE page from every real answer on the branch that
     * {@code userMessageId} hangs on (one {@code ## question} section each, sources merged). One answer: the same
     * page as {@link #createFromMessage}. None: 500 INTERNAL_ERROR.
     */
    UUID createFromChat(UUID userId, UUID chatId, UUID userMessageId, String title);

    /** Whether a turn holds {@code page:{id}}; 404 when the page is not the caller's. */
    boolean aiBusy(UUID userId, UUID pageId);

    /** Stores a new writing plan (§6.13 POST writing), page row locked; 409 AI_BUSY while a turn holds the lock. */
    PageDto startWriting(UUID userId, UUID pageId, String request, tools.jackson.databind.JsonNode plan);

    /** §6.13 PATCH writing: only EMPTY or FAILED items change. */
    PageDto editWriting(UUID userId, UUID pageId, PageRequests.EditWriting request);

    /** 409 REVIEW when a proposal of another group waits or the group has 12 (R3); 404 for another person's page. */
    void checkReview(UUID userId, UUID pageId, UUID groupId);

    /** A TRANSLATE proposal (§6.13 translate), page row locked and R3 checked again; no turn, no AI call. */
    com.learnai.dto.response.PageDtos.PageProposalDto insertTranslation(UUID userId, UUID pageId, UUID groupId,
            tools.jackson.databind.JsonNode anchor, tools.jackson.databind.JsonNode part, String text);
}
