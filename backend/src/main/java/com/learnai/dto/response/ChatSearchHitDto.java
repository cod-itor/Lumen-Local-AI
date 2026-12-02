package com.learnai.dto.response;

import java.util.UUID;

/**
 * One chat found by {@code GET /api/chats/search}. {@code messageId} / {@code snippet}: its newest message containing
 * the text (null when only the title matched). {@code matchStart} / {@code matchLength}: the hit inside
 * {@code snippet} in UTF-16 units, null when it could not be placed.
 */
public record ChatSearchHitDto(ChatDto chat, boolean titleMatch, UUID messageId, String snippet, Integer matchStart,
                               Integer matchLength) {
}
