package com.learnai.dto.response;

import java.util.List;
import java.util.UUID;

/**
 * {@code GET /api/documents/{id}/page-source} (API_CONTRACT §6.13): the text of an uploaded file to open as a page.
 * {@code title} is the file's Title style or first level-1 heading, or null; {@code lost} names what was dropped.
 */
public record PageSourceTextDto(UUID documentId, String filename, String format, String title, String text,
                                List<String> lost) {}
