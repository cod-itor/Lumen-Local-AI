package com.learnai.service;

import com.learnai.dto.response.PageSourceTextDto;

import java.util.UUID;

/** Files in and out of pages (API_CONTRACT §6.13): an uploaded file as page text, and a page as Markdown or Word. */
public interface PageFileService {

    /** Creates nothing and never writes to the document. */
    PageSourceTextDto pageSource(UUID userId, UUID documentId);

    /** {@code format} is {@code md} or {@code docx}. */
    ExportedFile export(UUID userId, UUID pageId, String format);

    record ExportedFile(String filename, String mediaType, byte[] bytes) {}
}
