package com.learnai.service.impl;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.config.PagesProperties;
import com.learnai.dto.response.PageSourceTextDto;
import com.learnai.entity.Document;
import com.learnai.entity.PageDoc;
import com.learnai.entity.enums.DocumentStatus;
import com.learnai.exception.ApiException;
import com.learnai.repository.DocumentRepository;
import com.learnai.repository.PageDocRepository;
import com.learnai.service.PageFileService;
import com.learnai.storage.FileStorage;
import com.learnai.util.PageFileName;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.JsonNodeFactory;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * §6.13 page-source and export. Text and Markdown never touch the AI service; Word goes through it with no database
 * transaction open (every repository call here is its own short read).
 */
@Service
@RequiredArgsConstructor
public class PageFileServiceImpl implements PageFileService {

    static final String MD = "text/markdown";
    static final String TXT = "text/plain";
    static final String DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    static final String UNREADABLE = "Lumen couldn't read this file as a page.";

    private final DocumentRepository documents;
    private final PageDocRepository pages;
    private final FileStorage storage;
    private final AiServiceClient ai;
    private final AiFeatures features;
    private final PagesProperties limits;

    @Override
    public PageSourceTextDto pageSource(UUID userId, UUID documentId) {
        Document d = documents.findByIdAndUserId(documentId, userId)
                .orElseThrow(() -> ApiException.notFound("document"));
        String mime = d.getMime();
        if (!MD.equals(mime) && !TXT.equals(mime) && !DOCX.equals(mime)) {
            throw new ApiException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "UNSUPPORTED_MEDIA_TYPE",
                    "A PDF can't be opened as a page. Open a Word, text or Markdown file.");
        }
        if (d.getStatus() != DocumentStatus.READY) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This document is not ready yet.",
                    Map.of("currentState", d.getStatus().name()));
        }
        List<String> lost = new ArrayList<>();
        String title = null;
        String text;
        String format = "MARKDOWN";
        if (DOCX.equals(mime)) {
            features.require(AiFeatures.Feature.DOCUMENTS);
            JsonNode r = docxImport(d.getStoragePath());
            for (JsonNode l : r.path("lost")) if (l.isString()) lost.add(l.asString());
            PageMarkdown.Imported im = PageMarkdown.importMarkdown(PageMarkdown.normalizeLines(
                    r.path("markdown").asString("")));
            title = im.title();
            text = im.text();
        } else {
            text = PageMarkdown.normalizeLines(readUtf8(d));
            if (MD.equals(mime)) {
                String body = PageMarkdown.withoutFrontMatter(text);
                if (body != null) {
                    lost.add(PageMarkdown.FRONT_MATTER);
                    text = body;
                }
                PageMarkdown.Imported im = PageMarkdown.importMarkdown(text);
                title = im.title();
                text = im.text();
            } else {
                format = "TEXT";
            }
        }
        text = PageMarkdown.safeLinks(text); // page content is Markdown, also for a .txt file
        if (text.isBlank()) text = "";
        int bytes = text.getBytes(StandardCharsets.UTF_8).length;
        if (bytes > limits.maxContentBytes()) {
            throw new ApiException(HttpStatus.PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE",
                    "This file is too long for one page.", Map.of("maxBytes", limits.maxContentBytes(), "bytes", bytes));
        }
        return new PageSourceTextDto(d.getId(), d.getFilename(), format, title, text, List.copyOf(lost));
    }

    @Override
    public ExportedFile export(UUID userId, UUID pageId, String format) {
        boolean word = "docx".equals(format);
        if (!word && !"md".equals(format)) throw ApiException.validation("format", "format is md or docx");
        PageDoc p = pages.findByIdAndUserId(pageId, userId).orElseThrow(() -> ApiException.notFound("page"));
        String title = p.getTitle() == null || p.getTitle().isBlank() ? "Untitled" : p.getTitle();
        String content = p.getContent() == null ? "" : p.getContent();
        List<JsonNode> sources = PageMarkdown.sourcesToList(content, p.getSources());
        if (!word) {
            return new ExportedFile(PageFileName.of(title, "md"), MD + ";charset=UTF-8",
                    PageMarkdown.export(title, content, sources).getBytes(StandardCharsets.UTF_8));
        }
        ArrayNode list = JsonNodeFactory.instance.arrayNode();
        for (JsonNode s : sources) {
            list.addObject().put("n", s.path("n").asInt()).put("title", s.path("title").asString(""))
                    .put("url", s.path("url").isString() ? s.get("url").asString() : null);
        }
        return new ExportedFile(PageFileName.of(title, "docx"), DOCX, ai.docxExport(title, content, list));
    }

    private JsonNode docxImport(String path) {
        try {
            return ai.docxImport(path);
        } catch (AiServiceException e) {
            switch (e.getCode()) {
                case "DOCX_UNREADABLE" -> throw unreadable();
                case "DOCX_TOO_LARGE" -> throw new ApiException(HttpStatus.PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE",
                        "This file is too long for one page.", e.getDetails());
                default -> throw e;
            }
        }
    }

    /** Strict UTF-8 as at upload: a NUL byte or invalid UTF-8 is 415; never guess an encoding. */
    private String readUtf8(Document d) {
        byte[] b;
        try {
            b = Files.readAllBytes(storage.resolve(d.getStoragePath()));
        } catch (IOException e) {
            throw unreadable();
        }
        if (!DocumentServiceImpl.strictUtf8(b)) throw unreadable();
        return new String(b, StandardCharsets.UTF_8);
    }

    private static ApiException unreadable() {
        return new ApiException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "UNSUPPORTED_MEDIA_TYPE", UNREADABLE);
    }
}
