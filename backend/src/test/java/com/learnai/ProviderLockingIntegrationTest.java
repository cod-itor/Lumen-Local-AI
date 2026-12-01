package com.learnai;

import com.jayway.jsonpath.JsonPath;
import com.learnai.client.AiServiceClient;
import com.learnai.repository.ModelProviderRepository;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import jakarta.servlet.http.Cookie;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

import javax.sql.DataSource;
import java.io.IOException;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

/**
 * QA round 2, A1/A2: the user's provider lock against a real Postgres (READ COMMITTED). A plain JDBC transaction plays
 * the other request: it takes the same user lock, writes, and commits only once the request under test is seen
 * waiting for a lock. The AI service is a JDK HttpServer on a free port.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Testcontainers
@TestPropertySource(properties = {
        "JWT_SECRET=test-secret-test-secret-test-secret-0123456789",
        "AI_SERVICE_TOKEN=test", "STORAGE_DIR=target/test-storage", "PUBLIC_URL=http://localhost:3000",
        "spring.config.import="})
class ProviderLockingIntegrationTest {

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer(
            DockerImageName.parse("pgvector/pgvector:pg16").asCompatibleSubstituteFor("postgres"))
            .withUrlParam("stringtype", "unspecified");

    private static final String ORIGIN = "http://localhost:3000";
    private static final String HOST_ON = """
            {"profile":"full","rulesVersion":"rules-test","features":{"hostChat":true,"documents":true,"webSearch":true},
             "featureReasons":{},"hostChatModels":["llama3.2"],"defaultChatModel":"llama3.2"}""";
    private static final String HOST_OFF = """
            {"profile":"full","rulesVersion":"rules-test","features":{"hostChat":false,"documents":true,"webSearch":true},
             "featureReasons":{"hostChat":"notInstalled"},"hostChatModels":[],"defaultChatModel":"llama3.2"}""";

    /** What the fake AI service answers on /capabilities. */
    private static final AtomicReference<String> CAPABILITIES = new AtomicReference<>(HOST_ON);
    /** Not null: every /capabilities call waits here until the test lets it go, then answers 503 (AI down). */
    private static final AtomicReference<BlockingQueue<CountDownLatch>> SLOW = new AtomicReference<>();
    private static final HttpServer AI = fakeAi();

    @DynamicPropertySource
    static void aiService(DynamicPropertyRegistry r) {
        r.add("AI_SERVICE_URL", () -> "http://127.0.0.1:" + AI.getAddress().getPort());
    }

    @Autowired
    MockMvc mvc;
    @Autowired
    JdbcTemplate jdbc;
    @Autowired
    DataSource dataSource;
    @Autowired
    AiServiceClient aiClient;

    private final ExecutorService background = Executors.newCachedThreadPool();

    @BeforeEach
    void setUp() {
        forgetCachedCapabilities(); // each case sets its own /capabilities answer
    }

    @AfterEach
    void tearDown() {
        SLOW.set(null);
        CAPABILITIES.set(HOST_ON);
        background.shutdownNow();
    }

    @AfterAll
    static void stopAi() {
        AI.stop(0);
    }

    // ------------------------------------------------------------------ the cases

    @Test
    void aListThatWaitsForTheLockSeesTheDefaultCreatedMeanwhile() throws Exception {
        CAPABILITIES.set(HOST_OFF); // no HOST row is created: the list goes straight to fixing the default
        User u = register("list");
        insert(jdbc, u.id(), "LOCAL_OLLAMA", "qwen3.5:2b", false); // a row, but no default yet

        UUID created;
        Future<MvcResult> list;
        try (Connection c = transaction()) {
            // create(makeDefault = true), statement by statement
            lockUser(c, u.id());
            update(c, "update model_providers set is_default = false where user_id = ? and is_default", u.id());
            created = insert(c, u.id(), "LOCAL_OLLAMA", "qwen3.5:4b", true);
            list = run(() -> mvc.perform(get("/api/providers").cookie(u.cookie())).andReturn());
            awaitSomeoneWaitingForALock();
            c.commit();
        }

        assertThat(list.get(30, TimeUnit.SECONDS).getResponse().getStatus()).isEqualTo(200);
        assertThat(defaults(u.id())).containsExactly(created);
    }

    @Test
    void aCreateThatWaitsForTheLockLeavesTheFirstRowTheDefault() throws Exception {
        CAPABILITIES.set(HOST_ON);
        User u = register("create");

        UUID host;
        Future<MvcResult> create;
        try (Connection c = transaction()) {
            // The automatic HOST row of a new user, as a list creates it: the user's first row and the default.
            lockUser(c, u.id());
            host = insert(c, u.id(), "HOST", "llama3.2", true);
            create = run(() -> mvc.perform(post("/api/providers").cookie(u.cookie()).header("Origin", ORIGIN)
                    .contentType(MediaType.APPLICATION_JSON).content("""
                            {"name":"My Ollama","kind":"LOCAL_OLLAMA","model":"qwen3.5:2b","makeDefault":false}"""))
                    .andReturn());
            awaitSomeoneWaitingForALock();
            c.commit();
        }

        MvcResult r = create.get(30, TimeUnit.SECONDS);
        assertThat(r.getResponse().getStatus()).as(r.getResponse().getContentAsString()).isEqualTo(201);
        assertThat((Boolean) JsonPath.read(r.getResponse().getContentAsString(), "$.isDefault")).isFalse();
        assertThat(defaults(u.id())).containsExactly(host);
        assertThat(jdbc.queryForObject("select count(*) from model_providers where user_id = ?", Integer.class, u.id()))
                .isEqualTo(2);
    }

    @Test
    void patchSettingsHoldsNoProviderLockWhileCapabilitiesIsSlow() throws Exception {
        User u = register("settings");
        insert(jdbc, u.id(), "LOCAL_OLLAMA", "qwen3.5:2b", true);
        UUID second = insert(jdbc, u.id(), "LOCAL_OLLAMA", "qwen3.5:4b", false);
        BlockingQueue<CountDownLatch> calls = new LinkedBlockingQueue<>();
        SLOW.set(calls);
        forgetCachedCapabilities();

        Future<MvcResult> patch = run(() -> mvc.perform(patch("/api/settings").cookie(u.cookie())
                .header("Origin", ORIGIN).contentType(MediaType.APPLICATION_JSON)
                .content("{\"defaultProviderId\":\"" + second + "\"}")).andReturn());
        int seen = 0;
        while (!patch.isDone()) {
            CountDownLatch call = calls.poll(200, TimeUnit.MILLISECONDS);
            if (call == null) continue;
            seen++;
            try (Connection c = transaction()) {
                // Both throw or answer false if PATCH holds a lock now: the rows (FOR UPDATE NOWAIT) or the user's.
                try (PreparedStatement ps = c.prepareStatement(
                        "select id from model_providers where user_id = ? for update nowait")) {
                    ps.setObject(1, u.id());
                    try (ResultSet rs = ps.executeQuery()) {
                        while (rs.next()) {
                            // read every row, so each one is locked or refused
                        }
                    }
                }
                assertThat(tryLockUser(c, u.id())).as("user lock free during /capabilities").isTrue();
                c.rollback();
            } finally {
                call.countDown();
            }
        }

        assertThat(seen).as("calls to the slow /capabilities").isPositive();
        MvcResult r = patch.get(30, TimeUnit.SECONDS);
        assertThat(r.getResponse().getStatus()).as(r.getResponse().getContentAsString()).isEqualTo(200);
        assertThat(defaults(u.id())).containsExactly(second);
    }

    // ------------------------------------------------------------------ helpers

    private record User(UUID id, Cookie cookie) {}

    private User register(String name) throws Exception {
        String email = name + "-" + UUID.randomUUID() + "@example.com";
        MvcResult r = mvc.perform(post("/api/auth/register").header("Origin", ORIGIN)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "\",\"email\":\"" + email + "\",\"password\":\"study2026\"}"))
                .andReturn();
        assertThat(r.getResponse().getStatus()).isEqualTo(201);
        String id = JsonPath.read(r.getResponse().getContentAsString(), "$.user.id");
        return new User(UUID.fromString(id), r.getResponse().getCookie("access_token"));
    }

    private Connection transaction() throws SQLException {
        Connection c = dataSource.getConnection();
        c.setAutoCommit(false);
        return c;
    }

    /** The lock ModelProviderRepository.lockUser takes, on a JDBC connection. */
    private static void lockUser(Connection c, UUID userId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("select pg_advisory_xact_lock("
                + ModelProviderRepository.USER_LOCK_SPACE + ", hashtext(?))")) {
            ps.setString(1, userId.toString());
            ps.executeQuery().close();
        }
    }

    private static boolean tryLockUser(Connection c, UUID userId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("select pg_try_advisory_xact_lock("
                + ModelProviderRepository.USER_LOCK_SPACE + ", hashtext(?))")) {
            ps.setString(1, userId.toString());
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                return rs.getBoolean(1);
            }
        }
    }

    private static void update(Connection c, String sql, UUID userId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setObject(1, userId);
            ps.executeUpdate();
        }
    }

    private static final String INSERT = """
            insert into model_providers (user_id, name, kind, model, model_profile, is_default, created_at)
            values (?, ?, ?, ?, cast(? as jsonb), ?, ?) returning id""";

    private static UUID insert(Connection c, UUID userId, String kind, String model, boolean isDefault)
            throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(INSERT)) {
            ps.setObject(1, userId);
            ps.setString(2, kind.equals("HOST") ? "Host model" : model);
            ps.setString(3, kind);
            ps.setString(4, model);
            ps.setString(5, "{\"contextWindow\":8192}");
            ps.setBoolean(6, isDefault);
            ps.setObject(7, java.sql.Timestamp.from(Instant.now()));
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                return rs.getObject(1, UUID.class);
            }
        }
    }

    private static UUID insert(JdbcTemplate jdbc, UUID userId, String kind, String model, boolean isDefault) {
        return jdbc.execute((java.sql.Connection c) -> insert(c, userId, kind, model, isDefault));
    }

    private List<UUID> defaults(UUID userId) {
        return jdbc.queryForList("select id from model_providers where user_id = ? and is_default", UUID.class, userId);
    }

    /** Until another session waits for a lock (the request under test reached the user lock or a row). */
    private void awaitSomeoneWaitingForALock() throws InterruptedException {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        while (System.nanoTime() < until) {
            Integer waiting = jdbc.queryForObject("select count(*) from pg_locks where not granted", Integer.class);
            if (waiting != null && waiting > 0) return;
            Thread.sleep(20);
        }
        throw new AssertionError("the request never waited for a lock");
    }

    private <T> Future<T> run(Callable<T> call) {
        return background.submit(call);
    }

    /** The backend keeps /capabilities for 10 s; the next call goes to the (slow) AI service again. */
    private void forgetCachedCapabilities() {
        ReflectionTestUtils.setField(aiClient, "capabilities", null);
        ReflectionTestUtils.setField(aiClient, "capabilitiesAt", Instant.EPOCH);
    }

    // ------------------------------------------------------------------ fake AI service

    private static HttpServer fakeAi() {
        try {
            HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            s.setExecutor(Executors.newCachedThreadPool());
            s.createContext("/", ProviderLockingIntegrationTest::answer);
            s.start();
            return s;
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static void answer(HttpExchange x) throws IOException {
        x.getRequestBody().readAllBytes();
        String path = x.getRequestURI().getPath();
        if (path.equals("/capabilities")) {
            BlockingQueue<CountDownLatch> slow = SLOW.get();
            if (slow != null) {
                CountDownLatch go = new CountDownLatch(1);
                slow.add(go);
                try {
                    go.await(4, TimeUnit.SECONDS); // below the backend's 5 s timeout
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                send(x, 503, "{\"code\":\"AI_SERVICE_UNAVAILABLE\",\"message\":\"slow\",\"retryable\":true}");
                return;
            }
            send(x, 200, CAPABILITIES.get());
        } else if (path.equals("/models/profile")) {
            send(x, 200, "{\"family\":\"test\",\"contextWindow\":8192}");
        } else {
            send(x, 404, "{\"code\":\"NOT_FOUND\",\"message\":\"not in the fake AI service\",\"retryable\":false}");
        }
    }

    private static void send(HttpExchange x, int status, String body) throws IOException {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        x.getResponseHeaders().add("Content-Type", "application/json");
        x.sendResponseHeaders(status, b.length);
        try (OutputStream out = x.getResponseBody()) {
            out.write(b);
        }
    }
}
