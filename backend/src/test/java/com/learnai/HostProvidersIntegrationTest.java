package com.learnai;

import com.learnai.client.AiServiceClient;
import jakarta.servlet.http.Cookie;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.caps;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Model switch against a real PostgreSQL: V8 on a filled database, and one HOST row per installed model per account. */
@SpringBootTest
@AutoConfigureMockMvc
@Testcontainers
@TestPropertySource(properties = {
        "JWT_SECRET=test-secret-test-secret-test-secret-0123456789",
        "AI_SERVICE_TOKEN=test", "STORAGE_DIR=target/test-storage", "PUBLIC_URL=http://localhost:3000",
        "AI_SERVICE_URL=http://127.0.0.1:9", "spring.config.import="})
class HostProvidersIntegrationTest {

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer(
            DockerImageName.parse("pgvector/pgvector:pg16").asCompatibleSubstituteFor("postgres"))
            .withUrlParam("stringtype", "unspecified");

    private static final String ORIGIN = "http://localhost:3000";
    private static final String ON = "{\"hostChat\":true,\"documents\":true,\"webSearch\":true}";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper json;
    @MockitoBean AiServiceClient ai;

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

    private JsonNode providers(User u) throws Exception {
        return json.readTree(mvc.perform(get("/api/providers").cookie(u.access()).header("Origin", ORIGIN))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
    }

    private static List<String> field(JsonNode list, String name) {
        List<String> out = new ArrayList<>();
        for (JsonNode p : list) out.add(p.path(name).asString());
        return out;
    }

    private static JsonNode byModel(JsonNode list, String model) {
        for (JsonNode p : list) if (p.path("model").asString().equals(model)) return p;
        return null;
    }

    @Test
    void eachAccountGetsItsOwnRowPerInstalledModel() throws Exception {
        when(ai.profile(anyString(), anyString(), any())).thenAnswer(i ->
                json.readTree("{\"family\":\"" + i.getArgument(1) + "\",\"contextWindow\":8192}"));
        when(ai.capabilities()).thenReturn(caps(ON, "llama3.2", "qwen3.5:9b"));
        User a = register("Ana");
        User b = register("Bo");

        JsonNode la = providers(a);
        JsonNode lb = providers(b);
        assertThat(field(la, "model")).containsExactly("llama3.2", "qwen3.5:9b");
        assertThat(field(la, "name")).containsExactly("llama3.2", "qwen3.5:9b");
        assertThat(byModel(la, "llama3.2").path("isDefault").asBoolean()).isTrue();
        assertThat(byModel(la, "qwen3.5:9b").path("modelProfile").path("family").asString()).isEqualTo("qwen3.5:9b");
        assertThat(field(lb, "model")).containsExactly("llama3.2", "qwen3.5:9b");
        assertThat(field(la, "id")).doesNotContainAnyElementsOf(field(lb, "id"));
        assertThat(field(providers(a), "id")).isEqualTo(field(la, "id")); // a second read adds nothing

        // B cannot reach A's rows.
        String aQwen = byModel(la, "qwen3.5:9b").path("id").asString();
        mvc.perform(post("/api/providers/" + aQwen + "/default").cookie(b.access()).header("Origin", ORIGIN))
                .andExpect(status().isNotFound());
        mvc.perform(post("/api/providers/" + aQwen + "/default").cookie(a.access()).header("Origin", ORIGIN))
                .andExpect(status().isOk());

        // qwen removed: A used it (a turn) → kept, not available, default moved; B never did → row gone.
        jdbc.update("INSERT INTO harness_turns (user_id, task, provider_id, provider_kind, model, generation, status, "
                + "request, expires_at) VALUES (?, 'TITLE', ?, 'HOST', 'qwen3.5:9b', 'SERVER', 'COMPLETED', '{}', now())",
                a.id(), UUID.fromString(aQwen));
        when(ai.capabilities()).thenReturn(caps(ON, "llama3.2"));
        la = providers(a);
        assertThat(field(la, "model")).containsExactly("llama3.2", "qwen3.5:9b");
        assertThat(byModel(la, "qwen3.5:9b").path("available").asBoolean()).isFalse();
        assertThat(byModel(la, "qwen3.5:9b").path("isDefault").asBoolean()).isFalse();
        assertThat(byModel(la, "llama3.2").path("isDefault").asBoolean()).isTrue();
        assertThat(field(providers(b), "model")).containsExactly("llama3.2");

        // qwen installed again (llama now reported as "llama3.2:latest", the same model): A's old row is available
        // again, B gets a new one, nobody gets a second llama row.
        when(ai.capabilities()).thenReturn(caps(ON, "llama3.2:latest", "qwen3.5:9b"));
        la = providers(a);
        assertThat(byModel(la, "qwen3.5:9b").path("id").asString()).isEqualTo(aQwen);
        assertThat(byModel(la, "qwen3.5:9b").path("available").asBoolean()).isTrue();
        assertThat(field(providers(b), "model")).containsExactly("llama3.2", "qwen3.5:9b");
    }

    @Test
    void v8MigratesAFilledDatabaseWithOneHostRowPerAccount() {
        jdbc.execute("CREATE DATABASE host_models_migration");
        String url = postgres.getJdbcUrl().replaceFirst("/[^/?]+(\\?|$)", "/host_models_migration$1");
        var ds = new DriverManagerDataSource(url, postgres.getUsername(), postgres.getPassword());
        Flyway.configure().dataSource(ds).target("7").load().migrate();
        JdbcTemplate old = new JdbcTemplate(ds);
        List<UUID> hostRows = new ArrayList<>();
        for (String name : List.of("one", "two")) {
            UUID user = UUID.randomUUID();
            UUID host = UUID.randomUUID();
            hostRows.add(host);
            old.update("INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, 'x', ?)",
                    user, name + "@example.com", name);
            old.update("INSERT INTO model_providers (id, user_id, name, kind, model, model_profile, is_default) "
                    + "VALUES (?, ?, 'Host model', 'HOST', 'llama3.2', '{}', true)", host, user);
            old.update("INSERT INTO harness_turns (user_id, task, provider_id, provider_kind, model, generation, "
                    + "status, request, expires_at) VALUES (?, 'MESSAGE', ?, 'HOST', 'llama3.2', 'SERVER', "
                    + "'COMPLETED', '{}', now())", user, host);
            old.update("INSERT INTO eval_runs (user_id, provider_id, provider_kind, model, suite, suite_version, mode, "
                    + "case_ids) VALUES (?, ?, 'HOST', 'llama3.2', 'core', 3, 'QUICK', '[]')", user, host);
        }

        var v8 = Flyway.configure().dataSource(ds).target("8").load().migrate();

        assertThat(v8.success).isTrue();
        assertThat(v8.targetSchemaVersion).isEqualTo("8");
        assertThat(old.queryForObject("SELECT count(*) FROM model_providers WHERE kind = 'HOST' AND name = 'Host model'",
                Integer.class)).isEqualTo(2);
        assertThat(old.queryForObject("SELECT count(*) FROM harness_turns WHERE provider_id IS NOT NULL",
                Integer.class)).isEqualTo(2);
        assertThat(old.queryForObject("SELECT count(*) FROM eval_runs WHERE provider_id IS NOT NULL",
                Integer.class)).isEqualTo(2);
        assertThat(old.queryForObject("SELECT count(*) FROM pg_indexes WHERE indexname = 'uq_model_providers_host'",
                Integer.class)).isZero();
        assertThat(old.queryForObject("SELECT count(*) FROM pg_indexes WHERE indexname = "
                + "'uq_model_providers_host_model'", Integer.class)).isEqualTo(1);
        UUID user = old.queryForObject("SELECT user_id FROM model_providers WHERE id = ?", UUID.class, hostRows.get(0));
        // A second installed model gets a row of its own; the same model twice is refused.
        old.update("INSERT INTO model_providers (user_id, name, kind, model, model_profile) "
                + "VALUES (?, 'qwen3.5:9b', 'HOST', 'qwen3.5:9b', '{}')", user);
        assertThatThrownBy(() -> old.update("INSERT INTO model_providers (user_id, name, kind, model, model_profile) "
                + "VALUES (?, 'again', 'HOST', 'llama3.2', '{}')", user))
                .isInstanceOf(DataIntegrityViolationException.class);
    }
}
