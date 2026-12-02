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
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;
import tools.jackson.databind.ObjectMapper;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Feature 14 against a real PostgreSQL: per-model numbers, the user filter, Model Test turns left out, thumbs. */
@SpringBootTest
@AutoConfigureMockMvc
@Testcontainers
@TestPropertySource(properties = {
        "JWT_SECRET=test-secret-test-secret-test-secret-0123456789",
        "AI_SERVICE_TOKEN=test", "STORAGE_DIR=target/test-storage", "PUBLIC_URL=http://localhost:3000",
        "AI_SERVICE_URL=http://127.0.0.1:9", "spring.config.import="})
class MetricsSummaryIntegrationTest {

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

    private ResultActions send(User u, MockHttpServletRequestBuilder b) throws Exception {
        return mvc.perform(b.cookie(u.access()).header("Origin", ORIGIN));
    }

    /** One finished turn with its metrics row, {@code days} ago. */
    private void turn(User u, String task, String pipeline, String model, String status, String grounding,
                      Integer jsonAttempts, String guardIn, double tps, int ttft, int days) {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO harness_turns (id, user_id, task, provider_kind, model, generation, status, request, "
                + "expires_at) VALUES (?, ?, ?, 'LOCAL_OLLAMA', ?, 'CLIENT', ?, '{}', now())", id, u.id(), task, model,
                status);
        jdbc.update("INSERT INTO turn_metrics (turn_id, user_id, task, pipeline, provider_kind, model, tokens_per_sec, "
                + "ttft_ms, grounding_level, json_attempts, guard_input_action, status, created_at) "
                + "VALUES (?, ?, ?, ?, 'LOCAL_OLLAMA', ?, ?, ?, ?, ?, ?, ?, now() - make_interval(days => ?))",
                id, u.id(), task, pipeline, model, tps, ttft, grounding, jsonAttempts, guardIn, status, days);
    }

    private void thumb(User u, String model, int rating) {
        UUID chat = UUID.randomUUID();
        jdbc.update("INSERT INTO chats (id, user_id, tab) VALUES (?, ?, 'CHAT')", chat, u.id());
        UUID m = UUID.randomUUID();
        jdbc.update("INSERT INTO messages (id, chat_id, role, content, meta) VALUES (?, ?, 'ASSISTANT', 'secret words', "
                + "cast(? as jsonb))", m, chat, "{\"model\":\"" + model + "\",\"providerKind\":\"LOCAL_OLLAMA\"}");
        jdbc.update("INSERT INTO feedback (message_id, user_id, rating) VALUES (?, ?, ?)", m, u.id(), rating);
    }

    @Test
    void perModelNumbersForTheCallerOnly() throws Exception {
        User a = register("Vichea");
        User b = register("Leakena");
        send(a, get("/api/metrics/summary")).andExpect(status().isOk()).andExpect(jsonPath("$.models").isEmpty());

        turn(a, "MESSAGE", "CHAT", "llama3.2", "COMPLETED", "NOT_APPLICABLE", null, "ALLOW", 20, 300, 1);
        turn(a, "MESSAGE", "RAG", "llama3.2", "COMPLETED", "GROUNDED", null, "ALLOW", 30, 500, 2);
        turn(a, "MESSAGE", "WEB", "llama3.2", "ABSTAINED", "ABSTAINED", null, "ALLOW", 10, 100, 3);
        turn(a, "QUIZ", null, "llama3.2", "FAILED", null, 3, null, 10, 100, 4);
        turn(a, "MESSAGE", "CHAT", "llama3.2", "BLOCKED", null, null, "BLOCK", 10, 100, 5);
        turn(a, "EVAL_CASE", "RAG", "llama3.2", "COMPLETED", "UNGROUNDED", null, "ALLOW", 99, 1, 1); // Model Test
        turn(a, "MESSAGE", "CHAT", "llama3.2", "COMPLETED", null, null, "ALLOW", 99, 1, 40); // older than 30 days
        turn(b, "MESSAGE", "CHAT", "llama3.2", "COMPLETED", null, null, "ALLOW", 99, 1, 1); // another person
        thumb(a, "llama3.2", 1);
        thumb(a, "llama3.2", -1);
        thumb(a, "qwen3.5:9b", 1);
        thumb(b, "llama3.2", -1);

        String body = send(a, get("/api/metrics/summary")).andExpect(status().isOk())
                .andExpect(jsonPath("$.models.length()").value(2))
                .andExpect(jsonPath("$.models[0].model").value("llama3.2"))
                .andExpect(jsonPath("$.models[0].providerKind").value("LOCAL_OLLAMA"))
                .andExpect(jsonPath("$.models[0].turns").value(5))
                .andExpect(jsonPath("$.models[0].avgTokensPerSec").value(16.0))
                .andExpect(jsonPath("$.models[0].avgTtftMs").value(220.0))
                .andExpect(jsonPath("$.models[0].pipelines.CHAT").value(2))
                .andExpect(jsonPath("$.models[0].pipelines.RAG").value(1))
                .andExpect(jsonPath("$.models[0].pipelines.WEB").value(1))
                .andExpect(jsonPath("$.models[0].grounding.checked").value(1))
                .andExpect(jsonPath("$.models[0].grounding.grounded").value(1))
                .andExpect(jsonPath("$.models[0].abstained").value(1))
                .andExpect(jsonPath("$.models[0].structuredRetries").value(1))
                .andExpect(jsonPath("$.models[0].failed").value(1))
                .andExpect(jsonPath("$.models[0].guardActed").value(1))
                .andExpect(jsonPath("$.models[0].feedback.up").value(1))
                .andExpect(jsonPath("$.models[0].feedback.down").value(1))
                .andExpect(jsonPath("$.models[1].model").value("qwen3.5:9b"))
                .andExpect(jsonPath("$.models[1].turns").value(0))
                .andExpect(jsonPath("$.models[1].feedback.up").value(1))
                .andReturn().getResponse().getContentAsString();
        assertThat(body).doesNotContain("secret words");

        send(a, get("/api/metrics/summary?from=2020-01-01")).andExpect(status().isBadRequest());
        send(b, get("/api/metrics/summary")).andExpect(jsonPath("$.models[0].turns").value(1))
                .andExpect(jsonPath("$.models[0].feedback.down").value(1));
    }
}
