package com.learnai.service;

import com.learnai.dto.request.PageRequests;
import com.learnai.dto.response.PageDtos.PageDto;
import com.learnai.dto.response.PageDtos.PageLimits;

import java.util.UUID;

/**
 * The page endpoints that talk to the AI service or to running turns (API_CONTRACT §6.13): writing plans, stop,
 * delete with an open turn, and the AI part of the limits. AI calls run outside any database transaction.
 */
public interface PageAiService {

    PageDto startWriting(UUID userId, UUID pageId, PageRequests.StartWriting request);

    PageDto stop(UUID userId, UUID pageId);

    void delete(UUID userId, UUID pageId, Long expectedRevision);

    PageLimits limits(UUID userId, UUID providerId);

    /** §6.13 translate: a TRANSLATE proposal ({@code PageProposalDto}), or with preview only {@code {text}}. */
    Object translate(UUID userId, UUID pageId, PageRequests.TranslatePage request);
}
