package com.learnai;

import com.learnai.storage.FileStorage;
import jakarta.servlet.http.Cookie;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.nio.charset.StandardCharsets;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * §6.13 page-source and export against a real PostgreSQL with the AI service stopped (nothing listens on port 9):
 * text, Markdown and the Markdown export still work; Word answers 503.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Testcontainers
@TestPropertySource(properties = {
        "JWT_SECRET=test-secret-test-secret-test-secret-0123456789",
        "AI_SERVICE_TOKEN=test", "STORAGE_DIR=target/test-storage", "PUBLIC_URL=http://localhost:3000",
        "AI_SERVICE_URL=http://127.0.0.1:9", "spring.config.import=", "PAGE_MAX_CONTENT_KB=1"})
class PageFilesIntegrationTest {

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer(
            DockerImageName.parse("pgvector/pgvector:pg16").asCompatibleSubstituteFor("postgres"))
            .withUrlParam("stringtype", "unspecified");

    private static final String ORIGIN = "http://localhost:3000";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper json;
    @Autowired FileStorage storage;

    private record User(UUID id, Cookie access) {}

    private User register(String name) throws Exception {
        String email = name + "-" + UUID.randomUUID() + "@example.com";
        var res = mvc.perform(post("/api/auth/register").header("Origin", ORIGIN)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "\",\"email\":\"" + email + "\",\"password\":\"study2026\"}"))
                .andExpect(status().isCreated()).andReturn().getResponse();
        UUID id = UUID.fromString(json.readTree(res.getContentAsString()).path("user").path("id").asString());
        return new User(id, res.getCookie("access_token"));
    }

    private ResultActions send(User u, MockHttpServletRequestBuilder b, String body) throws Exception {
        b.cookie(u.access()).header("Origin", ORIGIN);
        if (body != null) b.contentType(MediaType.APPLICATION_JSON).content(body);
        return mvc.perform(b);
    }

    private UUID document(User u, String filename, String mime, String status, byte[] bytes) {
        UUID id = UUID.randomUUID();
        String path = "users/" + u.id() + "/documents/" + id + "/" + filename;
        if (bytes != null) storage.write(path, bytes);
        jdbc.update("INSERT INTO documents (id, user_id, filename, mime, size_bytes, sha256, storage_path, status) "
                + "VALUES (?, ?, ?, ?, 5, ?, ?, ?)", id, u.id(), filename, mime, UUID.randomUUID().toString()
                .replace("-", "").repeat(2), path, status);
        return id;
    }

    private ResultActions source(User u, UUID doc) throws Exception {
        return send(u, get("/api/documents/" + doc + "/page-source"), null);
    }

    @Test
    void pageSourceWithTheAiServiceStopped() throws Exception {
        User a = register("Sophea");
        User b = register("Rith");
        UUID md = document(a, "essay.md", "text/markdown", "READY",
                "---\ntags: [x]\n---\r\n# Angkor\r\n\r\n# Temples\r\nOld.\r\n".getBytes(StandardCharsets.UTF_8));
        source(a, md).andExpect(status().isOk())
                .andExpect(jsonPath("$.documentId").value(md.toString()))
                .andExpect(jsonPath("$.filename").value("essay.md"))
                .andExpect(jsonPath("$.format").value("MARKDOWN"))
                .andExpect(jsonPath("$.title").value("Angkor"))
                .andExpect(jsonPath("$.text").value("## Temples\nOld.\n"))
                .andExpect(jsonPath("$.lost[0]").value("FRONT_MATTER"));
        UUID txt = document(a, "notes.txt", "text/plain", "READY",
                "﻿line one\r\nline two".getBytes(StandardCharsets.UTF_8));
        source(a, txt).andExpect(status().isOk()).andExpect(jsonPath("$.format").value("TEXT"))
                .andExpect(jsonPath("$.title").doesNotExist()).andExpect(jsonPath("$.text").value("line one\nline two"));

        source(a, document(a, "nul.txt", "text/plain", "READY", new byte[] {'a', 0}))
                .andExpect(status().isUnsupportedMediaType())
                .andExpect(jsonPath("$.message").value("Lumen couldn't read this file as a page."));
        source(a, document(a, "a.pdf", "application/pdf", "READY", null)).andExpect(status().isUnsupportedMediaType());
        source(a, document(a, "wait.md", "text/markdown", "PARSING", null)).andExpect(status().isConflict())
                .andExpect(jsonPath("$.details.currentState").value("PARSING"));
        source(a, document(a, "big.txt", "text/plain", "READY", "x".repeat(1025).getBytes(StandardCharsets.UTF_8)))
                .andExpect(status().isPayloadTooLarge()).andExpect(jsonPath("$.details.maxBytes").value(1024))
                .andExpect(jsonPath("$.details.bytes").value(1025));
        source(a, document(a, "cv.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                "READY", null)).andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("AI_SERVICE_UNAVAILABLE"));
        source(b, md).andExpect(status().isNotFound());

        // It creates nothing and never writes to the document.
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pages", Integer.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT status FROM documents WHERE id = ?", String.class, md))
                .isEqualTo("READY");
    }

    @Test
    void exportMarkdownWithTheAiServiceStopped() throws Exception {
        User a = register("Kosal");
        JsonNode page = json.readTree(send(a, post("/api/pages"), """
                {"title":"ទន្លេ / Mekong","content":"## River\\nLong [1].","sources":[
                 {"n":1,"kind":"WEB","title":"Mekong","url":"https://example.org/m"},
                 {"n":2,"kind":"WEB","title":"Unused","url":"https://example.org/u"}]}""")
                .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString());
        String id = page.path("id").asString();

        MockHttpServletResponse res = send(a, get("/api/pages/" + id + "/export?format=md"), null)
                .andExpect(status().isOk()).andReturn().getResponse();
        assertThat(res.getContentType()).startsWith("text/markdown").containsIgnoringCase("charset=UTF-8");
        assertThat(res.getHeader("X-Content-Type-Options")).isEqualTo("nosniff");
        assertThat(res.getHeader("Content-Disposition")).startsWith("attachment")
                .contains("filename*=UTF-8''%E1%9E%91%E1%9E%93%E1%9F%92%E1%9E%9B%E1%9F%81%20%20Mekong.md");
        assertThat(res.getContentAsString(StandardCharsets.UTF_8)).isEqualTo(
                "# ទន្លេ / Mekong\n\n## River\nLong [1].\n\n## Sources\n\n1. [Mekong](https://example.org/m)\n");

        send(a, get("/api/pages/" + id + "/export?format=docx"), null).andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("AI_SERVICE_UNAVAILABLE"));
        send(a, get("/api/pages/" + UUID.randomUUID() + "/export?format=md"), null).andExpect(status().isNotFound());
    }
}
