package com.learnai;

import jakarta.servlet.http.Cookie;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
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
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Search inside messages, not only titles: GET /api/chats/search against a real PostgreSQL. */
@SpringBootTest
@AutoConfigureMockMvc
@Testcontainers
@TestPropertySource(properties = {
        "JWT_SECRET=test-secret-test-secret-test-secret-0123456789",
        "AI_SERVICE_TOKEN=test", "STORAGE_DIR=target/test-storage", "PUBLIC_URL=http://localhost:3000",
        "AI_SERVICE_URL=http://127.0.0.1:9", "spring.config.import="})
class ChatSearchIntegrationTest {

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

    private UUID chat(User u, String tab, String title, int minutesAgo) {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO chats (id, user_id, tab, title, updated_at) VALUES (?, ?, ?, ?, "
                + "now() - make_interval(mins => ?))", id, u.id(), tab, title, minutesAgo);
        return id;
    }

    private UUID message(UUID chat, String role, String content, int minutesAgo) {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO messages (id, chat_id, role, content, created_at) VALUES (?, ?, ?, ?, "
                + "now() - make_interval(mins => ?))", id, chat, role, content, minutesAgo);
        return id;
    }

    /** {@code params}: name, value, name, value … (sent as they are, encoded once by MockMvc). */
    private ResultActions search(User u, String... params) throws Exception {
        var b = get("/api/chats/search").cookie(u.access()).header("Origin", ORIGIN);
        for (int i = 0; i < params.length; i += 2) b.param(params[i], params[i + 1]);
        return mvc.perform(b);
    }

    private JsonNode body(ResultActions r) throws Exception {
        return json.readTree(r.andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
    }

    @Test
    void findsMessageTextAndTitlesOfTheCallersChatsOnly() throws Exception {
        User a = register("Dara");
        User b = register("Bopha");
        UUID rivers = chat(a, "CHAT", "Rivers", 10);
        message(rivers, "USER", "Where does the Mekong start?", 30);
        String longText = "x ".repeat(300) + "The Mekong starts on the Tibetan Plateau.\n\nIt runs south " + "y ".repeat(300);
        UUID newest = message(rivers, "ASSISTANT", longText, 20);
        UUID mekong = chat(a, "DOCS", "Mekong notes", 5);
        UUID khmer = chat(a, "CHAT", "Khmer", 1);
        UUID km = message(khmer, "USER", "តើទន្លេមេគង្គចាប់ផ្តើមនៅឯណា?", 1);
        chat(a, "CHAT", "100% sure_thing", 50);
        UUID other = chat(b, "CHAT", "Mekong", 0);
        message(other, "USER", "Mekong secret", 0);

        // Message text and titles, newest chat first; one hit per chat (its newest matching message).
        JsonNode r = body(search(a, "q", "mekong"));
        assertThat(r.path("totalItems").asInt()).isEqualTo(2);
        assertThat(r.path("items").get(0).path("chat").path("id").asString()).isEqualTo(mekong.toString());
        assertThat(r.path("items").get(0).path("titleMatch").asBoolean()).isTrue();
        assertThat(r.path("items").get(0).path("messageId").isNull()).isTrue();
        JsonNode hit = r.path("items").get(1);
        assertThat(hit.path("chat").path("id").asString()).isEqualTo(rivers.toString());
        assertThat(hit.path("titleMatch").asBoolean()).isFalse();
        assertThat(hit.path("messageId").asString()).isEqualTo(newest.toString());
        String snippet = hit.path("snippet").asString();
        assertThat(snippet).startsWith("…").endsWith("…").doesNotContain("\n").contains("The Mekong starts");
        assertThat(snippet.substring(hit.path("matchStart").asInt(),
                hit.path("matchStart").asInt() + hit.path("matchLength").asInt())).isEqualTo("Mekong");

        // Khmer matches inside a word (no spaces between Khmer words); tab filter; paging.
        JsonNode k = body(search(a, "q", "មេគង្គ"));
        assertThat(k.path("totalItems").asInt()).isEqualTo(1);
        assertThat(k.path("items").get(0).path("messageId").asString()).isEqualTo(km.toString());
        assertThat(k.path("items").get(0).path("snippet").asString()).isEqualTo("តើទន្លេមេគង្គចាប់ផ្តើមនៅឯណា?");
        assertThat(body(search(a, "q", "mekong", "tab", "DOCS")).path("totalItems").asInt()).isEqualTo(1);
        JsonNode p1 = body(search(a, "q", "mekong", "size", "1", "page", "1"));
        assertThat(p1.path("items")).hasSize(1);
        assertThat(p1.path("totalPages").asInt()).isEqualTo(2);
        // size outside 1–50 is clamped, and the response says which size was used.
        assertThat(body(search(a, "q", "mekong", "size", "999")).path("size").asInt()).isEqualTo(50);
        assertThat(body(search(a, "q", "mekong", "size", "0")).path("size").asInt()).isEqualTo(1);

        // LIKE characters are literal.
        assertThat(body(search(a, "q", "%")).path("totalItems").asInt()).isEqualTo(1);
        assertThat(body(search(a, "q", "0% sure_")).path("totalItems").asInt()).isEqualTo(1);
        assertThat(body(search(a, "q", "_")).path("totalItems").asInt()).isEqualTo(1);

        // Bad input.
        search(a, "q", "  ").andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        search(a, "q", "a".repeat(201)).andExpect(status().isBadRequest());
        search(a).andExpect(status().isBadRequest());
    }
}
