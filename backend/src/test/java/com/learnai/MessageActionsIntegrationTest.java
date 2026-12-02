package com.learnai;

import com.learnai.client.AiServiceClient;
import jakarta.servlet.http.Cookie;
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
import tools.jackson.databind.ObjectMapper;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** API_CONTRACT §6.3 message actions against a real PostgreSQL: feedback upsert, meta.feedback, translate cache. */
@SpringBootTest
@AutoConfigureMockMvc
@Testcontainers
@TestPropertySource(properties = {
        "JWT_SECRET=test-secret-test-secret-test-secret-0123456789",
        "AI_SERVICE_TOKEN=test", "STORAGE_DIR=target/test-storage", "PUBLIC_URL=http://localhost:3000",
        "AI_SERVICE_URL=http://127.0.0.1:9", "spring.config.import="})
class MessageActionsIntegrationTest {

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

    private Cookie register(String name) throws Exception {
        String email = name + "-" + UUID.randomUUID() + "@example.com";
        return mvc.perform(post("/api/auth/register").header("Origin", ORIGIN).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "\",\"email\":\"" + email + "\",\"password\":\"study2026\"}"))
                .andExpect(status().isCreated()).andReturn().getResponse().getCookie("access_token");
    }

    private ResultActions send(Cookie c, MockHttpServletRequestBuilder b, String body) throws Exception {
        b.cookie(c).header("Origin", ORIGIN);
        if (body != null) b.contentType(MediaType.APPLICATION_JSON).content(body);
        return mvc.perform(b);
    }

    @Test
    void rateChangeRatingTranslateAndOwnership() throws Exception {
        Cookie a = register("Dara");
        UUID chat = UUID.fromString(json.readTree(send(a, post("/api/chats"), "{\"tab\":\"CHAT\"}")
                .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString()).path("id").asString());
        UUID question = jdbc.queryForObject("insert into messages (chat_id, role, content) values (?, 'USER', 'Hi') "
                + "returning id", UUID.class, chat);
        UUID answer = jdbc.queryForObject("insert into messages (chat_id, parent_id, role, content, original_content) "
                + "values (?, ?, 'ASSISTANT', 'សួស្តី', 'Hello') returning id", UUID.class, chat, question);

        send(a, post("/api/messages/" + answer + "/feedback"), "{\"rating\":-1,\"reason\":\"bad_khmer\"}")
                .andExpect(status().isNoContent());
        send(a, get("/api/chats/" + chat + "/messages"), null).andExpect(status().isOk())
                .andExpect(jsonPath("$.messages[0].meta.feedback").isEmpty())
                .andExpect(jsonPath("$.messages[1].meta.feedback.rating").value(-1))
                .andExpect(jsonPath("$.messages[1].meta.feedback.reason").value("bad_khmer"));

        send(a, post("/api/messages/" + answer + "/feedback"), "{\"rating\":1}").andExpect(status().isNoContent());
        assertThat(jdbc.queryForObject("select count(*) from feedback where message_id = ?", Integer.class, answer))
                .isEqualTo(1);
        send(a, get("/api/chats/" + chat + "/messages"), null)
                .andExpect(jsonPath("$.messages[1].meta.feedback.rating").value(1))
                .andExpect(jsonPath("$.messages[1].meta.feedback.reason").isEmpty());

        send(a, post("/api/messages/" + question + "/feedback"), "{\"rating\":1}")
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));
        send(a, post("/api/messages/" + answer + "/feedback"), "{\"rating\":1,\"reason\":\"" + "x".repeat(501) + "\"}")
                .andExpect(status().isBadRequest());

        // The English original answers without the translator.
        send(a, post("/api/messages/" + answer + "/translate"), "{\"target\":\"EN\"}").andExpect(status().isOk())
                .andExpect(jsonPath("$.messageId").value(answer.toString())).andExpect(jsonPath("$.target").value("EN"))
                .andExpect(jsonPath("$.text").value("Hello"));
        send(a, post("/api/messages/" + answer + "/translate"), "{\"target\":\"FR\"}")
                .andExpect(status().isBadRequest());
        verify(ai, never()).translate(anyString(), anyString(), anyString());

        Cookie b = register("Vanna");
        send(b, post("/api/messages/" + answer + "/feedback"), "{\"rating\":1}").andExpect(status().isNotFound());
        send(b, post("/api/messages/" + answer + "/translate"), "{\"target\":\"EN\"}")
                .andExpect(status().isNotFound());
    }
}
