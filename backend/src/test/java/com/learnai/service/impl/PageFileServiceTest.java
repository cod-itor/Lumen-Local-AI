package com.learnai.service.impl;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.config.PagesProperties;
import com.learnai.dto.response.PageSourceTextDto;
import com.learnai.entity.Document;
import com.learnai.entity.PageDoc;
import com.learnai.entity.enums.DocumentStatus;
import com.learnai.entity.enums.PageOrigin;
import com.learnai.exception.ApiException;
import com.learnai.repository.DocumentRepository;
import com.learnai.repository.PageDocRepository;
import com.learnai.service.PageFileService;
import com.learnai.storage.FileStorage;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.JsonNode;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.caps;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/** §6.13 page-source (every branch) and export, with the AI service mocked. */
class PageFileServiceTest {

    private static final UUID USER = UUID.randomUUID();
    private static final PagesProperties LIMITS = new PagesProperties(1, 200, 30, 50, 10, 12); // 1 KB pages

    private final DocumentRepository documents = mock(DocumentRepository.class);
    private final PageDocRepository pages = mock(PageDocRepository.class);
    private final FileStorage storage = mock(FileStorage.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final PageFileServiceImpl service =
            new PageFileServiceImpl(documents, pages, storage, ai, new AiFeatures(ai), LIMITS);
    @TempDir Path dir;

    @BeforeEach
    void setUp() {
        when(ai.capabilities()).thenReturn(caps("{\"documents\":true}"));
    }

    private Document doc(String filename, String mime, DocumentStatus status, byte[] bytes) throws Exception {
        String path = "users/x/" + filename;
        Path f = dir.resolve(filename);
        if (bytes != null) Files.write(f, bytes);
        when(storage.resolve(path)).thenReturn(f);
        Document d = Document.builder().id(UUID.randomUUID()).userId(USER).filename(filename).mime(mime)
                .storagePath(path).status(status).build();
        when(documents.findByIdAndUserId(d.getId(), USER)).thenReturn(Optional.of(d));
        return d;
    }

    private static byte[] utf8(String s) {
        return s.getBytes(StandardCharsets.UTF_8);
    }

    private static void assertStatus(Runnable call, HttpStatus status) {
        assertThatThrownBy(call::run).isInstanceOfSatisfying(ApiException.class,
                e -> assertThat(e.getStatus()).isEqualTo(status));
    }

    @Test
    void textFileWithBomAndCrlfNeedsNoAiService() throws Exception {
        when(ai.capabilities()).thenThrow(AiServiceException.unavailable());
        Document d = doc("notes.txt", PageFileServiceImpl.TXT, DocumentStatus.READY, utf8("﻿# Not a title\r\nline"));
        PageSourceTextDto r = service.pageSource(USER, d.getId());
        assertThat(r).isEqualTo(new PageSourceTextDto(d.getId(), "notes.txt", "TEXT", null, "# Not a title\nline",
                java.util.List.of()));
        verify(ai, org.mockito.Mockito.never()).docxImport(anyString());
    }

    @Test
    void markdownLosesFrontMatterAndGivesItsTitle() throws Exception {
        Document d = doc("essay.md", PageFileServiceImpl.MD, DocumentStatus.READY,
                utf8("---\nauthor: Sok\n---\n# ប្រវត្តិ\n\n# Part one\nText.\n"));
        PageSourceTextDto r = service.pageSource(USER, d.getId());
        assertThat(r.format()).isEqualTo("MARKDOWN");
        assertThat(r.title()).isEqualTo("ប្រវត្តិ");
        assertThat(r.text()).isEqualTo("## Part one\nText.\n");
        assertThat(r.lost()).containsExactly("FRONT_MATTER");
        verifyNoInteractions(ai);
    }

    @Test
    void nulOrInvalidUtf8Is415() throws Exception {
        Document nul = doc("a.txt", PageFileServiceImpl.TXT, DocumentStatus.READY, new byte[] {'a', 0, 'b'});
        Document latin1 = doc("b.md", PageFileServiceImpl.MD, DocumentStatus.READY, new byte[] {'c', (byte) 0xE9});
        Document missing = doc("c.txt", PageFileServiceImpl.TXT, DocumentStatus.READY, null);
        for (Document d : new Document[] {nul, latin1, missing}) {
            assertThatThrownBy(() -> service.pageSource(USER, d.getId())).isInstanceOfSatisfying(ApiException.class,
                    e -> {
                        assertThat(e.getStatus()).isEqualTo(HttpStatus.UNSUPPORTED_MEDIA_TYPE);
                        assertThat(e.getMessage()).isEqualTo("Lumen couldn't read this file as a page.");
                    });
        }
    }

    @Test
    void pdfIs415AndNotReadyIs409AndForeignIs404() throws Exception {
        Document pdf = doc("a.pdf", "application/pdf", DocumentStatus.READY, utf8("%PDF-"));
        assertStatus(() -> service.pageSource(USER, pdf.getId()), HttpStatus.UNSUPPORTED_MEDIA_TYPE);
        Document busy = doc("d.md", PageFileServiceImpl.MD, DocumentStatus.EMBEDDING, utf8("x"));
        assertThatThrownBy(() -> service.pageSource(USER, busy.getId())).isInstanceOfSatisfying(ApiException.class,
                e -> assertThat(e.getDetails()).isEqualTo(Map.of("currentState", "EMBEDDING")));
        assertStatus(() -> service.pageSource(UUID.randomUUID(), busy.getId()), HttpStatus.NOT_FOUND);
    }

    @Test
    void textOverThePageLimitIs413AndEmptyIsBlank() throws Exception {
        Document big = doc("big.txt", PageFileServiceImpl.TXT, DocumentStatus.READY, utf8("ក".repeat(400))); // 1200 B
        assertThatThrownBy(() -> service.pageSource(USER, big.getId())).isInstanceOfSatisfying(ApiException.class,
                e -> {
                    assertThat(e.getStatus()).isEqualTo(HttpStatus.PAYLOAD_TOO_LARGE);
                    assertThat(e.getDetails()).isEqualTo(Map.of("maxBytes", 1024, "bytes", 1200));
                });
        Document empty = doc("e.md", PageFileServiceImpl.MD, DocumentStatus.READY, utf8("\n \n"));
        assertThat(service.pageSource(USER, empty.getId()).text()).isEmpty();
    }

    @Test
    void docxGoesThroughTheAiServiceWithItsStoragePath() throws Exception {
        Document d = doc("cv.docx", PageFileServiceImpl.DOCX, DocumentStatus.READY, null);
        when(ai.docxImport("users/x/cv.docx")).thenReturn(JSON.readTree(
                "{\"markdown\":\"# My CV\\r\\n\\n# Skills\\nJava\",\"lost\":[\"IMAGES:2\",\"COMMENTS\"]}"));
        PageSourceTextDto r = service.pageSource(USER, d.getId());
        assertThat(r.title()).isEqualTo("My CV");
        assertThat(r.text()).isEqualTo("## Skills\nJava");
        assertThat(r.format()).isEqualTo("MARKDOWN");
        assertThat(r.lost()).containsExactly("IMAGES:2", "COMMENTS");
    }

    @Test
    void docxErrorsMapToTheContractCodes() throws Exception {
        Document d = doc("x.docx", PageFileServiceImpl.DOCX, DocumentStatus.READY, null);
        when(ai.docxImport(anyString())).thenThrow(
                new AiServiceException(HttpStatus.BAD_GATEWAY, "DOCX_UNREADABLE", "bad", false));
        assertStatus(() -> service.pageSource(USER, d.getId()), HttpStatus.UNSUPPORTED_MEDIA_TYPE);
        doThrow(new AiServiceException(HttpStatus.BAD_GATEWAY, "DOCX_TOO_LARGE", "big", false))
                .when(ai).docxImport(anyString());
        assertStatus(() -> service.pageSource(USER, d.getId()), HttpStatus.PAYLOAD_TOO_LARGE);
        doThrow(AiServiceException.unavailable()).when(ai).docxImport(anyString());
        assertThatThrownBy(() -> service.pageSource(USER, d.getId())).isInstanceOfSatisfying(ApiException.class,
                e -> assertThat(e.getCode()).isEqualTo("AI_SERVICE_UNAVAILABLE"));
    }

    @Test
    void docxWithDocumentsOffIsFeatureUnavailable() throws Exception {
        when(ai.capabilities()).thenReturn(caps("{\"documents\":false}"));
        Document d = doc("y.docx", PageFileServiceImpl.DOCX, DocumentStatus.READY, null);
        assertThatThrownBy(() -> service.pageSource(USER, d.getId())).isInstanceOfSatisfying(ApiException.class,
                e -> {
                    assertThat(e.getStatus()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
                    assertThat(e.getCode()).isEqualTo("FEATURE_UNAVAILABLE");
                });
    }

    @Test
    void exportMarkdownAndWord() throws Exception {
        PageDoc p = PageDoc.builder().id(UUID.randomUUID()).userId(USER).title("ទន្លេ: Mekong?")
                .content("## River\nLong [2].").origin(PageOrigin.BLANK)
                .sources(JSON.readTree("[{\"n\":1,\"kind\":\"WEB\",\"title\":\"A\",\"url\":\"https://a.org\"},"
                        + "{\"n\":2,\"kind\":\"WEB\",\"title\":\"B\",\"url\":\"https://b.org\"}]")).build();
        when(pages.findByIdAndUserId(p.getId(), USER)).thenReturn(Optional.of(p));
        when(ai.docxExport(anyString(), anyString(), any())).thenReturn(new byte[] {'P', 'K'});

        PageFileService.ExportedFile md = service.export(USER, p.getId(), "md");
        assertThat(md.filename()).isEqualTo("ទន្លេ Mekong.md");
        assertThat(new String(md.bytes(), StandardCharsets.UTF_8))
                .isEqualTo("# ទន្លេ: Mekong?\n\n## River\nLong [2].\n\n## Sources\n\n2. [B](https://b.org)\n");

        PageFileService.ExportedFile word = service.export(USER, p.getId(), "docx");
        assertThat(word.filename()).isEqualTo("ទន្លេ Mekong.docx");
        assertThat(word.mediaType()).isEqualTo(PageFileServiceImpl.DOCX);
        verify(ai).docxExport(eq("ទន្លេ: Mekong?"), eq("## River\nLong [2]."),
                eq((JsonNode) JSON.readTree("[{\"n\":2,\"title\":\"B\",\"url\":\"https://b.org\"}]")));

        assertStatus(() -> service.export(USER, p.getId(), "pdf"), HttpStatus.BAD_REQUEST);
        assertStatus(() -> service.export(UUID.randomUUID(), p.getId(), "md"), HttpStatus.NOT_FOUND);
    }
}
