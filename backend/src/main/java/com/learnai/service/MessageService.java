package com.learnai.service;

import com.learnai.dto.request.MessageRequests;
import com.learnai.dto.response.TranslationDto;

import java.util.UUID;

/** Actions on one message (API_CONTRACT §6.3). Another person's message is 404. */
public interface MessageService {

    /** Saves or replaces the caller's rating of an assistant message. */
    void rate(UUID userId, UUID messageId, MessageRequests.Rate request);

    /** The answer in EN or KM: the cache, the English original, or a machine translation that is then cached. */
    TranslationDto translate(UUID userId, UUID messageId, MessageRequests.Translate request);
}
