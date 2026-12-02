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

/** Feature 10 against a real PostgreSQL: My mistakes and the study stats, owner checks included. */
@SpringBootTest
@AutoConfigureMockMvc
@Testcontainers
@TestPropertySource(properties = {
        "JWT_SECRET=test-secret-test-secret-test-secret-0123456789",
        "AI_SERVICE_TOKEN=test", "STORAGE_DIR=target/test-storage", "PUBLIC_URL=http://localhost:3000",
        "AI_SERVICE_URL=http://127.0.0.1:9", "spring.config.import="})
class LearningProgressIntegrationTest {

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

    @Test
    void mistakesAndStats() throws Exception {
        User a = register("Sokha");
        User b = register("Nary");
        send(b, get("/api/learning/stats")).andExpect(status().isOk())
                .andExpect(jsonPath("$.timezone").value("Asia/Phnom_Penh")).andExpect(jsonPath("$.streakDays").value(0))
                .andExpect(jsonPath("$.activeDays").isEmpty()).andExpect(jsonPath("$.quizzesPassedThisWeek").value(0))
                .andExpect(jsonPath("$.weakSteps").isEmpty());

        UUID path = UUID.randomUUID();
        jdbc.update("INSERT INTO learning_paths (id, user_id, goal, state, plan) VALUES (?, ?, 'Photosynthesis', "
                + "'ACTIVE', '{\"title\":\"How plants make food\",\"level\":\"BEGINNER\",\"steps\":[]}')", path, a.id());
        UUID step = UUID.randomUUID();
        jdbc.update("INSERT INTO learning_steps (id, path_id, position, title, summary, objectives, status, "
                + "best_score) VALUES (?, ?, 1, 'Light and leaves', 's', '[]', 'CURRENT', 0.5)", step, path);
        UUID quiz = UUID.randomUUID();
        jdbc.update("INSERT INTO quizzes (id, user_id, step_id, questions) VALUES (?, ?, ?, ?)", quiz, a.id(), step, """
                [{"question":"What do leaves take in?","options":["Oxygen","Carbon dioxide","Salt","Sand"],
                  "answerIndex":1,"explanation":"Leaves take in carbon dioxide.","evidence":"Plants take in CO2."},
                 {"question":"What gives the energy?","options":["Wind","Soil","Sunlight","Rain"],
                  "answerIndex":2,"explanation":"Sunlight gives the energy.","evidence":"Light powers it."}]""");
        jdbc.update("INSERT INTO quiz_attempts (quiz_id, user_id, answers, score, passed) "
                + "VALUES (?, ?, '[0,2]', 0.5, false)", quiz, a.id());

        String mistakes = send(a, get("/api/learning-paths/" + path + "/mistakes")).andExpect(status().isOk())
                .andExpect(jsonPath("$.pathId").value(path.toString()))
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].question").value("What do leaves take in?"))
                .andExpect(jsonPath("$.items[0].chosenIndex").value(0))
                .andExpect(jsonPath("$.items[0].answerIndex").value(1))
                .andExpect(jsonPath("$.items[0].stepPosition").value(1))
                .andReturn().getResponse().getContentAsString();
        String stats = send(a, get("/api/learning/stats")).andExpect(status().isOk())
                .andExpect(jsonPath("$.streakDays").value(1)).andExpect(jsonPath("$.activeDays.length()").value(1))
                .andExpect(jsonPath("$.quizzesPassedThisWeek").value(0))
                .andExpect(jsonPath("$.weakSteps[0].pathTitle").value("How plants make food"))
                .andExpect(jsonPath("$.weakSteps[0].stepTitle").value("Light and leaves"))
                .andExpect(jsonPath("$.weakSteps[0].bestScore").value(0.5))
                .andReturn().getResponse().getContentAsString();
        assertThat(json.readTree(mistakes).path("items").get(0).path("evidence").asString())
                .isEqualTo("Plants take in CO2.");
        assertThat(json.readTree(stats).path("activeDays").get(0).asString()).matches("\\d{4}-\\d{2}-\\d{2}");

        // Another person's path is 404 and their stats stay empty.
        send(b, get("/api/learning-paths/" + path + "/mistakes")).andExpect(status().isNotFound());
        send(b, get("/api/learning/stats")).andExpect(jsonPath("$.weakSteps").isEmpty())
                .andExpect(jsonPath("$.streakDays").value(0));
        // Reading mistakes and stats changes nothing.
        assertThat(jdbc.queryForObject("SELECT status FROM learning_steps WHERE id = ?", String.class, step))
                .isEqualTo("CURRENT");
    }
}
