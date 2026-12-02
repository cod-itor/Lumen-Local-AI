package com.learnai;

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
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** "Your data": usage and the account zip against a real PostgreSQL (feature 11, parts B and C). */
@SpringBootTest
@AutoConfigureMockMvc
@Testcontainers
@TestPropertySource(properties = {
        "JWT_SECRET=test-secret-test-secret-test-secret-0123456789",
        "AI_SERVICE_TOKEN=test", "STORAGE_DIR=target/test-storage", "PUBLIC_URL=http://localhost:3000",
        "AI_SERVICE_URL=http://127.0.0.1:9", "spring.config.import="})
class AccountDataIntegrationTest {

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer(
            DockerImageName.parse("pgvector/pgvector:pg16").asCompatibleSubstituteFor("postgres"))
            .withUrlParam("stringtype", "unspecified");

    private static final String ORIGIN = "http://localhost:3000";
    private static final byte[] KEY = "SECRET-PROVIDER-KEY".getBytes(StandardCharsets.UTF_8);

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper json;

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

    /** A chat with one question, one rated answer, a project, a document row, a page and a provider with a key. */
    private void fill(User u, String word) throws Exception {
        UUID project = UUID.randomUUID();
        jdbc.update("INSERT INTO projects (id, user_id, name) VALUES (?, ?, ?)", project, u.id(), word + " project");
        UUID chat = UUID.randomUUID();
        jdbc.update("INSERT INTO chats (id, user_id, tab, title, project_id) VALUES (?, ?, 'CHAT', ?, ?)", chat,
                u.id(), word + " chat", project);
        UUID q = UUID.randomUUID();
        UUID a = UUID.randomUUID();
        jdbc.update("INSERT INTO messages (id, chat_id, role, content, created_at) VALUES (?, ?, 'USER', ?, "
                + "now() - interval '1 minute')", q, chat, "What is " + word + "?");
        jdbc.update("INSERT INTO messages (id, chat_id, parent_id, role, content) VALUES (?, ?, ?, 'ASSISTANT', ?)",
                a, chat, q, word + " is an answer.");
        jdbc.update("INSERT INTO feedback (message_id, user_id, rating, reason) VALUES (?, ?, 1, 'Good')", a, u.id());
        jdbc.update("INSERT INTO documents (user_id, filename, mime, size_bytes, sha256, storage_path, status) "
                + "VALUES (?, ?, 'text/plain', 300, ?, ?, 'READY')", u.id(), word + ".txt",
                UUID.randomUUID().toString().replace("-", "").repeat(2), "users/" + u.id() + "/secret-path.txt");
        jdbc.update("INSERT INTO model_providers (user_id, name, kind, base_url, model, api_key_encrypted, "
                + "model_profile) VALUES (?, 'Remote', 'REMOTE_URL', 'https://x.example', 'm', ?, '{}')", u.id(), KEY);
        send(u, post("/api/pages"), "{\"title\":\"" + word + " notes\",\"content\":\"## Part\\n" + word
                + " text.\"}").andExpect(status().isCreated());
    }

    private Map<String, String> unzip(byte[] zip) throws Exception {
        Map<String, String> out = new LinkedHashMap<>();
        try (ZipInputStream z = new ZipInputStream(new ByteArrayInputStream(zip), StandardCharsets.UTF_8)) {
            for (ZipEntry e; (e = z.getNextEntry()) != null; ) {
                out.put(e.getName(), new String(z.readAllBytes(), StandardCharsets.UTF_8));
            }
        }
        return out;
    }

    @Test
    void usageAndExportHoldOnlyTheCallersData() throws Exception {
        User a = register("Dara");
        User b = register("Bopha");
        fill(a, "photosynthesis");
        fill(b, "zzsecretbopha");

        send(a, get("/api/users/me/usage"), null).andExpect(status().isOk())
                .andExpect(jsonPath("$.chats").value(1)).andExpect(jsonPath("$.documents").value(1))
                .andExpect(jsonPath("$.images").value(0)).andExpect(jsonPath("$.pages").value(1))
                .andExpect(jsonPath("$.learningPaths").value(0))
                .andExpect(jsonPath("$.storageBytes").value(300 + "## Part\nphotosynthesis text.".length()))
                .andExpect(jsonPath("$.storageLimitBytes").value((500L + 50L) * 1024 * 1024));

        MvcResult started = send(a, get("/api/users/me/export"), null)
                .andExpect(request().asyncStarted()).andReturn();
        MockHttpServletResponse res = mvc.perform(asyncDispatch(started)).andExpect(status().isOk())
                .andReturn().getResponse();
        assertThat(res.getContentType()).isEqualTo("application/zip");
        assertThat(res.getHeader("Content-Disposition")).startsWith("attachment")
                .containsPattern("lumen-export-\\d{4}-\\d{2}-\\d{2}\\.zip");
        assertThat(res.getHeader("X-Content-Type-Options")).isEqualTo("nosniff");

        Map<String, String> files = unzip(res.getContentAsByteArray());
        assertThat(files.keySet()).containsExactly("README.txt", "data.json", "chats/001 photosynthesis chat.md",
                "pages/001 photosynthesis notes.md");
        JsonNode data = json.readTree(files.get("data.json"));
        assertThat(data.path("account").path("name").asString()).isEqualTo("Dara");
        assertThat(data.path("settings").path("disabledRules").isArray()).isTrue();
        assertThat(data.path("projects").get(0).path("name").asString()).isEqualTo("photosynthesis project");
        JsonNode chat = data.path("chats").get(0);
        assertThat(chat.path("messages")).hasSize(2);
        assertThat(chat.path("messages").get(1).path("feedback").path("rating").asInt()).isEqualTo(1);
        assertThat(data.path("pages").get(0).path("content").asString()).isEqualTo("## Part\nphotosynthesis text.");
        assertThat(files.get("chats/001 photosynthesis chat.md")).startsWith("# photosynthesis chat\n\n### You · ")
                .contains("What is photosynthesis?").contains("### Lumen · ").contains("photosynthesis is an answer.");
        assertThat(files.get("pages/001 photosynthesis notes.md"))
                .isEqualTo("# photosynthesis notes\n\n## Part\nphotosynthesis text.\n");

        String all = String.join("\n", files.values());
        String hash = jdbc.queryForObject("SELECT password_hash FROM users WHERE id = ?", String.class, a.id());
        assertThat(all).doesNotContain("zzsecretbopha").doesNotContain(hash).doesNotContain("password_hash").doesNotContain("passwordHash")
                .doesNotContain("api_key").doesNotContain("apiKey").doesNotContain("token_hash")
                .doesNotContain("secret-path").doesNotContain("SECRET-PROVIDER-KEY")
                .doesNotContain(HexFormat.of().formatHex(KEY)).doesNotContain(Base64.getEncoder().encodeToString(KEY))
                .doesNotContain("x.example");
        for (String t : jdbc.queryForList("SELECT token_hash FROM refresh_tokens WHERE user_id = ?", String.class,
                a.id())) {
            assertThat(all).doesNotContain(t);
        }

        // One export per hour.
        send(a, get("/api/users/me/export"), null).andExpect(status().isTooManyRequests());
        // The other person's own export is not affected and holds only their rows.
        MvcResult other = send(b, get("/api/users/me/export"), null).andExpect(request().asyncStarted()).andReturn();
        String bAll = String.join("\n",
                unzip(mvc.perform(asyncDispatch(other)).andReturn().getResponse().getContentAsByteArray()).values());
        assertThat(bAll).contains("zzsecretbopha").doesNotContain("photosynthesis");
    }
}
