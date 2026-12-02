package com.learnai;

import com.learnai.client.AiServiceClient;
import jakarta.servlet.http.Cookie;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;
import reactor.core.publisher.Flux;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.util.UUID;

import static com.learnai.FeatureTestSupport.caps;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Pages → Documents ("use a page as a source") and the pages origin filter, against a real PostgreSQL. */
@SpringBootTest
@AutoConfigureMockMvc
@Testcontainers
@TestPropertySource(properties = {
        "JWT_SECRET=test-secret-test-secret-test-secret-0123456789",
        "AI_SERVICE_TOKEN=test", "STORAGE_DIR=target/test-storage", "PUBLIC_URL=http://localhost:3000",
        "AI_SERVICE_URL=http://127.0.0.1:9", "spring.config.import="})
class PageDocumentCopyIntegrationTest {

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer(
            DockerImageName.parse("pgvector/pgvector:pg16").asCompatibleSubstituteFor("postgres"))
            .withUrlParam("stringtype", "unspecified");

    private static final String ORIGIN = "http://localhost:3000";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper json;
    @MockitoBean AiServiceClient ai;

    private volatile boolean documentsOn = true;

    private record User(UUID id, Cookie access) {}

    @BeforeEach
    void mockAi() {
        when(ai.capabilities()).thenAnswer(i -> caps("{\"documents\":" + documentsOn + "}"));
        when(ai.ingest(any())).thenReturn(Flux.never()); // the copy stays UPLOADED until the test moves it on
    }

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

    private JsonNode body(ResultActions r) throws Exception {
        return json.readTree(r.andReturn().getResponse().getContentAsString());
    }

    private UUID page(User u, String title, String content) throws Exception {
        return UUID.fromString(body(send(u, post("/api/pages"), json.createObjectNode().put("title", title)
                .put("content", content).toString()).andExpect(status().isCreated())).path("id").asString());
    }

    /** What the ingest job would leave: the document READY (so it can be replaced). */
    private void ingested(UUID documentId) {
        jdbc.update("UPDATE jobs SET status = 'SUCCEEDED' WHERE payload ->> 'documentId' = ?", documentId.toString());
        jdbc.update("UPDATE documents SET status = 'READY' WHERE id = ?", documentId);
    }

    @Test
    void aPageBecomesADocumentAndAChangeReplacesItsText() throws Exception {
        User a = register("Dara");
        User b = register("Bopha");
        UUID p = page(a, "Rivers: notes", "## Mekong\nThe Mekong is long [1].");
        String url = "/api/pages/" + p + "/document";

        // First time: 201 DocumentDto, a .md file named after the title, the page's Markdown.
        JsonNode d = body(send(a, post(url), null).andExpect(status().isCreated()));
        UUID docId = UUID.fromString(d.path("id").asString());
        assertThat(d.path("filename").asString()).isEqualTo("Rivers notes.md");
        assertThat(d.path("mime").asString()).isEqualTo("text/markdown");
        String stored = jdbc.queryForObject("SELECT storage_path FROM documents WHERE id = ?", String.class, docId);
        assertThat(java.nio.file.Files.readString(java.nio.file.Path.of("target/test-storage", stored)))
                .startsWith("# Rivers: notes").contains("The Mekong is long [1].");
        send(a, get("/api/pages/" + p), null).andExpect(jsonPath("$.documentCopy.documentId").value(docId.toString()))
                .andExpect(jsonPath("$.documentCopy.revision").value(0))
                .andExpect(jsonPath("$.documentCopy.upToDate").value(true));

        // Unchanged: the existing copy, 200, no second document.
        ingested(docId);
        send(a, post(url), null).andExpect(status().isOk()).andExpect(jsonPath("$.id").value(docId.toString()));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM documents WHERE user_id = ?", Integer.class, a.id()))
                .isEqualTo(1);

        // Changed: the list shows the copy is old; again → same id, new text, indexed again (UPLOADED).
        send(a, patch("/api/pages/" + p), "{\"expectedRevision\":0,\"content\":\"## Mekong\\nNew text.\"}")
                .andExpect(status().isOk());
        send(a, get("/api/pages"), null).andExpect(jsonPath("$.items[0].documentCopy.upToDate").value(false));
        send(a, post(url), null).andExpect(status().isOk()).andExpect(jsonPath("$.id").value(docId.toString()))
                .andExpect(jsonPath("$.status").value("UPLOADED"));
        assertThat(java.nio.file.Files.readString(java.nio.file.Path.of("target/test-storage", stored)))
                .contains("New text.").doesNotContain("long [1]");
        send(a, get("/api/pages/" + p), null).andExpect(jsonPath("$.documentCopy.revision").value(1))
                .andExpect(jsonPath("$.documentCopy.upToDate").value(true));
        // While that document is being read again, a further change waits (409).
        send(a, patch("/api/pages/" + p), "{\"expectedRevision\":1,\"content\":\"## Mekong\\nThird.\"}")
                .andExpect(status().isOk());
        send(a, post(url), null).andExpect(status().isConflict());

        // Another person's page: 404. An empty page: 400. Documents off: 503.
        send(b, post(url), null).andExpect(status().isNotFound());
        send(a, post("/api/pages/" + page(a, "Empty", "  ") + "/document"), null).andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        documentsOn = false;
        send(a, post("/api/pages/" + page(a, "Off", "text") + "/document"), null)
                .andExpect(status().isServiceUnavailable()).andExpect(jsonPath("$.code").value("FEATURE_UNAVAILABLE"))
                .andExpect(jsonPath("$.details.feature").value("documents"));
        documentsOn = true;

        // A full account: 429 QUOTA_EXCEEDED {quota:'storage'}.
        jdbc.update("INSERT INTO documents (user_id, filename, mime, size_bytes, sha256, storage_path, status) "
                + "VALUES (?, 'big.txt', 'text/plain', ?, ?, 'x', 'READY')", b.id(), 10L * 1024 * 1024 * 1024,
                "0".repeat(64));
        send(b, post("/api/pages/" + page(b, "Mine", "text") + "/document"), null)
                .andExpect(status().isTooManyRequests()).andExpect(jsonPath("$.code").value("QUOTA_EXCEEDED"))
                .andExpect(jsonPath("$.details.quota").value("storage"));

        // Deleting the page keeps the document; deleting the document clears the page's copy.
        UUID q = page(a, "Keep", "text");
        UUID kept = UUID.fromString(body(send(a, post("/api/pages/" + q + "/document"), null)).path("id").asString());
        send(a, delete("/api/pages/" + q), null).andExpect(status().isNoContent());
        assertThat(jdbc.queryForObject("SELECT count(*) FROM documents WHERE id = ?", Integer.class, kept)).isEqualTo(1);
        jdbc.update("DELETE FROM documents WHERE id = ?", docId);
        send(a, get("/api/pages/" + p), null).andExpect(jsonPath("$.documentCopy").isEmpty());
    }

    @Test
    void thePagesListFiltersByOrigin() throws Exception {
        User a = register("Sophea");
        page(a, "Blank one", "x");
        UUID chat = UUID.randomUUID();
        jdbc.update("INSERT INTO chats (id, user_id, tab, title) VALUES (?, ?, 'CHAT', 'c')", chat, a.id());
        jdbc.update("INSERT INTO pages (user_id, chat_id, origin, title, title_source, content, content_bytes, "
                + "word_count, sources, updated_at) VALUES (?, ?, 'CHAT', 'By Lumen', 'DEFAULT', '', 0, 0, '[]', now())",
                a.id(), chat);
        JsonNode lumen = body(send(a, get("/api/pages?origin=CHAT,MESSAGE"), null).andExpect(status().isOk()));
        assertThat(lumen.path("totalItems").asInt()).isEqualTo(1);
        assertThat(lumen.path("items").get(0).path("title").asString()).isEqualTo("By Lumen");
        assertThat(lumen.path("items").get(0).path("chatId").asString()).isEqualTo(chat.toString());
        assertThat(body(send(a, get("/api/pages?origin=BLANK"), null)).path("totalItems").asInt()).isEqualTo(1);
        assertThat(body(send(a, get("/api/pages"), null)).path("totalItems").asInt()).isEqualTo(2);
        send(a, get("/api/pages?origin=NOPE"), null).andExpect(status().isBadRequest());
    }
}
