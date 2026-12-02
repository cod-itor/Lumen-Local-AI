package com.learnai;

import jakarta.servlet.http.Cookie;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Pages stage 1 (API_CONTRACT §6.13) against a real PostgreSQL: V6, saves, versions, origins, deletion. */
@SpringBootTest
@AutoConfigureMockMvc
@Testcontainers
@TestPropertySource(properties = {
        "JWT_SECRET=test-secret-test-secret-test-secret-0123456789",
        "AI_SERVICE_TOKEN=test", "STORAGE_DIR=target/test-storage", "PUBLIC_URL=http://localhost:3000",
        "AI_SERVICE_URL=http://127.0.0.1:9", "spring.config.import=", "PAGE_MAX_PER_USER=4"})
class PageIntegrationTest {

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer(
            DockerImageName.parse("pgvector/pgvector:pg16").asCompatibleSubstituteFor("postgres"))
            .withUrlParam("stringtype", "unspecified");

    private static final String ORIGIN = "http://localhost:3000";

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

    private ResultActions send(User u, org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder b,
                               String body) throws Exception {
        b.cookie(u.access()).header("Origin", ORIGIN);
        if (body != null) b.contentType(MediaType.APPLICATION_JSON).content(body);
        return mvc.perform(b);
    }

    private JsonNode body(ResultActions r) throws Exception {
        return json.readTree(r.andReturn().getResponse().getContentAsString());
    }

    private UUID createPage(User u, String body) throws Exception {
        return UUID.fromString(body(send(u, post("/api/pages"), body).andExpect(status().isCreated()))
                .path("id").asString());
    }

    @Test
    void createSaveConflictResolveRestoreAndDelete() throws Exception {
        User a = register("Sok");
        JsonNode created = body(send(a, post("/api/pages"), "{\"title\":\"Plan\",\"content\":\"one\"}")
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.origin").value("BLANK")).andExpect(jsonPath("$.revision").value(0))
                .andExpect(jsonPath("$.titleSource").value("USER")).andExpect(jsonPath("$.aiBusy").value(false))
                .andExpect(jsonPath("$.limits.maxContentBytes").value(262144)));
        UUID id = UUID.fromString(created.path("id").asString());
        String url = "/api/pages/" + id;

        send(a, patch(url), "{\"expectedRevision\":0,\"content\":\"two ក\"}").andExpect(status().isOk())
                .andExpect(jsonPath("$.revision").value(1)).andExpect(jsonPath("$.contentBytes").value(7));
        send(a, patch(url), "{\"content\":\"x\"}").andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        send(a, patch(url), "{\"expectedRevision\":0,\"content\":\"three\"}").andExpect(status().isConflict())
                .andExpect(jsonPath("$.details.currentState").value("STALE"))
                .andExpect(jsonPath("$.details.currentRevision").value(1));

        // Another device saves anyway: the text it overwrites is kept as a CONFLICT version, under the row lock.
        send(a, patch(url), "{\"expectedRevision\":0,\"content\":\"three\",\"force\":true}")
                .andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(2))
                .andExpect(jsonPath("$.versionCreated").value(true));
        JsonNode versions = body(send(a, get(url + "/versions"), null).andExpect(status().isOk()));
        assertThat(versions.path("totalItems").asInt()).isEqualTo(1);
        JsonNode conflict = versions.path("items").get(0);
        assertThat(conflict.path("reason").asString()).isEqualTo("CONFLICT");
        assertThat(conflict.path("revision").asInt()).isEqualTo(1);
        assertThat(conflict.has("content")).isFalse();
        send(a, get(url + "/versions/" + conflict.path("id").asString()), null)
                .andExpect(jsonPath("$.content").value("two ក"));

        // Accepting a proposal: one BEFORE_AI version for its group.
        UUID group = UUID.randomUUID();
        UUID proposal = UUID.randomUUID();
        jdbc.update("INSERT INTO page_proposals (id, page_id, user_id, group_id, kind, anchor, text) "
                + "VALUES (?, ?, ?, ?, 'EDIT', '{\"kind\":\"END\"}', 'new words')", proposal, id, a.id(), group);
        send(a, get(url), null).andExpect(jsonPath("$.pendingProposals").value(1))
                .andExpect(jsonPath("$.proposals[0].join").value("BLOCK"))
                .andExpect(jsonPath("$.proposals[0].part").doesNotExist());
        send(a, patch(url), "{\"expectedRevision\":2,\"content\":\"three new words\",\"resolve\":[{\"id\":\""
                + proposal + "\",\"outcome\":\"ACCEPTED\"}]}").andExpect(status().isOk())
                .andExpect(jsonPath("$.revision").value(3));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM page_versions WHERE page_id = ? AND reason = 'BEFORE_AI' "
                + "AND group_id = ?", Integer.class, id, group)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT status FROM page_proposals WHERE id = ?", String.class, proposal))
                .isEqualTo("ACCEPTED");

        // Restore while the AI holds the page: refused; then restore the CONFLICT copy.
        UUID turn = UUID.randomUUID();
        jdbc.update("INSERT INTO harness_turns (id, user_id, task, lock_key, provider_kind, model, generation, status, "
                + "request, expires_at) VALUES (?, ?, 'PAGE_EDIT', ?, 'HOST', 'llama3.2', 'SERVER', 'GENERATING', "
                + "'{}', now() + interval '10 minutes')", turn, a.id(), "page:" + id);
        send(a, get(url), null).andExpect(jsonPath("$.aiBusy").value(true));
        send(a, get("/api/pages"), null).andExpect(jsonPath("$.items[0].aiBusy").value(true));
        String restore = url + "/versions/" + conflict.path("id").asString() + "/restore";
        send(a, post(restore), "{\"expectedRevision\":3}").andExpect(status().isConflict())
                .andExpect(jsonPath("$.details.currentState").value("AI_BUSY"));
        jdbc.update("UPDATE harness_turns SET status = 'CANCELLED' WHERE id = ?", turn);
        send(a, post(restore), "{\"expectedRevision\":2}").andExpect(status().isConflict())
                .andExpect(jsonPath("$.details.currentState").value("STALE"));
        send(a, post(restore), "{\"expectedRevision\":3}").andExpect(status().isOk())
                .andExpect(jsonPath("$.content").value("two ក")).andExpect(jsonPath("$.revision").value(4));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM page_versions WHERE page_id = ? "
                + "AND reason = 'BEFORE_RESTORE' AND content = 'three new words'", Integer.class, id)).isEqualTo(1);

        // A manual version of a revision that is already kept answers the stored row with 200.
        send(a, post(url + "/versions"), "{\"label\":\"mine\"}").andExpect(status().isCreated());
        send(a, post(url + "/versions"), "{}").andExpect(status().isOk());

        send(a, delete(url).param("expectedRevision", "3"), null).andExpect(status().isConflict())
                .andExpect(jsonPath("$.details.currentState").value("STALE"));
        send(a, delete(url).param("expectedRevision", "4"), null).andExpect(status().isNoContent());
        send(a, get(url), null).andExpect(status().isNotFound());
        send(a, patch(url), "{\"expectedRevision\":4,\"content\":\"back\"}").andExpect(status().isNotFound());
        assertThat(jdbc.queryForObject("SELECT count(*) FROM page_versions WHERE page_id = ?", Integer.class, id))
                .isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM page_proposals WHERE page_id = ?", Integer.class, id))
                .isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pages WHERE id = ?", Integer.class, id)).isZero();
    }

    @Test
    void anotherPersonsPageIsNotFoundAndAccountDeletionRemovesPages() throws Exception {
        User a = register("Dara");
        User b = register("Vibol");
        UUID id = createPage(a, "{\"content\":\"private\"}");
        String url = "/api/pages/" + id;
        send(b, get(url), null).andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("NOT_FOUND"));
        send(b, patch(url), "{\"expectedRevision\":0,\"content\":\"mine\"}").andExpect(status().isNotFound());
        send(b, get(url + "/versions"), null).andExpect(status().isNotFound());
        send(b, delete(url), null).andExpect(status().isNotFound());
        send(b, post("/api/pages"), "{\"copyOf\":\"" + id + "\"}").andExpect(status().isNotFound());
        send(b, get("/api/pages"), null).andExpect(jsonPath("$.totalItems").value(0));
        send(a, get(url), null).andExpect(jsonPath("$.content").value("private"));

        // Deleting the account leaves no page, version or proposal row (the register limit allows 5 users here).
        send(a, post(url + "/versions"), "{\"label\":\"kept\"}").andExpect(status().isCreated());
        jdbc.update("INSERT INTO page_proposals (page_id, user_id, group_id, kind, anchor, text) "
                + "VALUES (?, ?, ?, 'SECTION', '{\"kind\":\"END\"}', 'text')", id, a.id(), UUID.randomUUID());
        send(a, delete("/api/users/me"), "{\"password\":\"study2026\"}").andExpect(status().isNoContent());
        for (String table : new String[] {"pages", "page_versions", "page_proposals"}) {
            assertThat(jdbc.queryForObject("SELECT count(*) FROM " + table + " WHERE user_id = ?", Integer.class,
                    a.id())).as(table).isZero();
        }
    }

    @Test
    void theListIsPagedHasNoContentSearchesLiterallyAndStopsAtTheLimit() throws Exception {
        User a = register("Chan");
        createPage(a, "{\"title\":\"50% off\",\"content\":\"a\"}");
        createPage(a, "{\"title\":\"Plain\",\"content\":\"b\"}");
        UUID copy = createPage(a, "{\"title\":\"Long_name\",\"content\":\"c\"}");
        createPage(a, "{\"copyOf\":\"" + copy + "\"}");
        send(a, post("/api/pages"), "{}").andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("QUOTA_EXCEEDED"))
                .andExpect(jsonPath("$.details.quota").value("pages")).andExpect(jsonPath("$.details.limit").value(4));

        JsonNode list = body(send(a, get("/api/pages").param("size", "3"), null).andExpect(status().isOk()));
        assertThat(list.path("totalItems").asInt()).isEqualTo(4);
        assertThat(list.path("totalPages").asInt()).isEqualTo(2);
        assertThat(list.path("items").get(0).path("title").asString()).isEqualTo("Long_name (copy)");
        assertThat(list.path("items").get(0).has("content")).isFalse();
        assertThat(list.path("items").get(0).path("origin").asString()).isEqualTo("COPY");
        send(a, get("/api/pages").param("q", "%"), null).andExpect(jsonPath("$.totalItems").value(1))
                .andExpect(jsonPath("$.items[0].title").value("50% off"));
        send(a, get("/api/pages").param("q", "G_N"), null).andExpect(jsonPath("$.totalItems").value(2));
        send(a, get("/api/pages").param("q", "g!n"), null).andExpect(jsonPath("$.totalItems").value(0));
    }

    @Test
    void deletingTheChatProjectOrDocumentKeepsThePage() throws Exception {
        User a = register("Srey");
        UUID chat = UUID.fromString(body(send(a, post("/api/chats"), "{\"tab\":\"CHAT\"}")
                .andExpect(status().isCreated())).path("id").asString());
        UUID project = UUID.fromString(body(send(a, post("/api/projects"), "{\"name\":\"Biology\"}")
                .andExpect(status().isCreated())).path("id").asString());
        send(a, patch("/api/chats/" + chat), "{\"projectId\":\"" + project + "\"}").andExpect(status().isOk());
        UUID message = UUID.randomUUID();
        jdbc.update("INSERT INTO messages (id, chat_id, role, content, translations, meta) "
                + "VALUES (?, ?, 'ASSISTANT', 'An answer', '{}', '{}')", message, chat);
        UUID doc = UUID.randomUUID();
        jdbc.update("INSERT INTO documents (id, user_id, filename, mime, size_bytes, sha256, storage_path, status) "
                + "VALUES (?, ?, 'essay.md', 'text/markdown', 5, ?, ?, 'READY')", doc, a.id(), "a".repeat(64),
                "users/" + a.id() + "/documents/" + doc + "/essay.md");
        UUID pdf = UUID.randomUUID();
        jdbc.update("INSERT INTO documents (id, user_id, filename, mime, size_bytes, sha256, storage_path, status) "
                + "VALUES (?, ?, 'a.pdf', 'application/pdf', 5, ?, 'x.pdf', 'READY')", pdf, a.id(), "b".repeat(64));

        UUID fromChat = createPage(a, "{\"chatId\":\"" + chat + "\",\"content\":\"x\"}");
        UUID fromMessage = createPage(a, "{\"chatId\":\"" + chat + "\",\"sourceMessageId\":\"" + message
                + "\",\"content\":\"An answer\"}");
        UUID imported = createPage(a, "{\"title\":\"Essay\",\"sourceDocumentId\":\"" + doc
                + "\",\"content\":\"## One\"}");
        send(a, post("/api/pages"), "{\"sourceDocumentId\":\"" + pdf + "\",\"content\":\"x\"}")
                .andExpect(status().isUnsupportedMediaType());
        send(a, get("/api/pages/" + fromMessage), null).andExpect(jsonPath("$.origin").value("MESSAGE"))
                .andExpect(jsonPath("$.chatTitle").value("New chat"));
        send(a, get("/api/pages/" + imported + "/versions"), null)
                .andExpect(jsonPath("$.items[0].reason").value("IMPORT"));

        send(a, delete("/api/projects/" + project), null).andExpect(status().isNoContent());
        send(a, get("/api/pages/" + fromChat), null).andExpect(jsonPath("$.chatId").value(chat.toString()));

        send(a, delete("/api/chats/" + chat), null).andExpect(status().isNoContent());
        send(a, get("/api/pages/" + fromChat), null).andExpect(status().isOk())
                .andExpect(jsonPath("$.chatId").doesNotExist()).andExpect(jsonPath("$.chatTitle").doesNotExist());
        send(a, get("/api/pages/" + fromMessage), null).andExpect(jsonPath("$.sourceMessageId").doesNotExist())
                .andExpect(jsonPath("$.content").value("An answer"));

        send(a, delete("/api/documents/" + doc), null).andExpect(status().isNoContent());
        send(a, get("/api/pages/" + imported), null).andExpect(jsonPath("$.sourceDocumentId").doesNotExist())
                .andExpect(jsonPath("$.sourceFilename").value("essay.md")).andExpect(jsonPath("$.origin").value("IMPORT"));
    }

    @Test
    void v6MigratesADatabaseThatAlreadyHasChatsDocumentsAndTurns() {
        jdbc.execute("CREATE DATABASE pages_migration");
        String url = postgres.getJdbcUrl().replaceFirst("/[^/?]+(\\?|$)", "/pages_migration$1");
        var ds = new DriverManagerDataSource(url, postgres.getUsername(), postgres.getPassword());
        Flyway.configure().dataSource(ds).target("5").load().migrate();
        JdbcTemplate old = new JdbcTemplate(ds);
        UUID user = UUID.randomUUID();
        UUID chat = UUID.randomUUID();
        UUID message = UUID.randomUUID();
        old.update("INSERT INTO users (id, email, password_hash, name) VALUES (?, 'old@example.com', 'x', 'Old')", user);
        old.update("INSERT INTO chats (id, user_id, tab, updated_at) VALUES (?, ?, 'CHAT', now())", chat, user);
        old.update("INSERT INTO messages (id, chat_id, role, content, translations, meta) "
                + "VALUES (?, ?, 'USER', 'សួស្តី old message', '{}', '{\"task\":\"MESSAGE\"}')", message, chat);
        old.update("INSERT INTO documents (user_id, filename, mime, size_bytes, sha256, storage_path) "
                + "VALUES (?, 'a.txt', 'text/plain', 1, ?, 'a.txt')", user, "c".repeat(64));
        old.update("INSERT INTO harness_turns (user_id, chat_id, task, lock_key, provider_kind, model, generation, "
                + "status, request, expires_at) VALUES (?, ?, 'MESSAGE', ?, 'HOST', 'llama3.2', 'SERVER', "
                + "'COMPLETED', '{}', now())", user, chat, "chat:" + chat);

        var result = Flyway.configure().dataSource(ds).target("6").load().migrate();

        assertThat(result.success).isTrue();
        assertThat(result.targetSchemaVersion).isEqualTo("6");
        assertThat(old.queryForObject("SELECT content FROM messages WHERE id = ?", String.class, message))
                .isEqualTo("សួស្តី old message");
        assertThat(old.queryForObject("SELECT meta::text FROM messages WHERE id = ?", String.class, message))
                .isEqualTo("{\"task\": \"MESSAGE\"}");
        assertThat(old.queryForObject("SELECT count(*) FROM pages", Integer.class)).isZero();
        assertThat(old.queryForObject("SELECT count(*) FROM harness_turns", Integer.class)).isEqualTo(1);

        // V7 on the same filled database: an index and two empty custom-instruction columns.
        var v7 = Flyway.configure().dataSource(ds).target("7").load().migrate();
        assertThat(v7.success).isTrue();
        assertThat(v7.targetSchemaVersion).isEqualTo("7");
        assertThat(old.queryForObject("SELECT count(*) FROM user_settings WHERE about_me IS NOT NULL "
                + "OR how_to_answer IS NOT NULL", Integer.class)).isZero();
        assertThat(old.queryForObject("SELECT count(*) FROM pg_indexes WHERE indexname = "
                + "'idx_turn_metrics_user_created'", Integer.class)).isEqualTo(1);
    }
}
