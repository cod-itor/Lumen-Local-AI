package com.learnai;

import com.learnai.client.AiEvent;
import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import jakarta.servlet.http.Cookie;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import com.learnai.repository.HarnessTurnRepository;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;
import reactor.core.publisher.Flux;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Pages stage 2 (API_CONTRACT §6.13) against a real PostgreSQL with the AI service mocked: a writing plan, CLIENT
 * page turns (outline, section, blocked section), saves during a turn, stop, delete with a turn open, and a chat
 * answer that opens a page.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Testcontainers
@TestPropertySource(properties = {
        "JWT_SECRET=test-secret-test-secret-test-secret-0123456789",
        "AI_SERVICE_TOKEN=test", "STORAGE_DIR=target/test-storage", "PUBLIC_URL=http://localhost:3000",
        "AI_SERVICE_URL=http://127.0.0.1:9", "spring.config.import="})
class PageTurnIntegrationTest {

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer(
            DockerImageName.parse("pgvector/pgvector:pg16").asCompatibleSubstituteFor("postgres"))
            .withUrlParam("stringtype", "unspecified");

    private static final String ORIGIN = "http://localhost:3000";
    private static final String PLAN = """
            {"kind":"ESSAY","single":false,"length":"NORMAL","sections":{"min":3,"max":5},"topic":"Rivers",
             "requestEnglish":"an essay about rivers","requestLanguage":"EN",
             "template":{"title":"Rivers","sections":[]}}""";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper json;
    @Autowired HarnessTurnRepository turnRepo;
    @Autowired TransactionTemplate tx;
    @MockitoBean AiServiceClient ai;

    private record User(UUID id, Cookie access, UUID provider) {}

    /** What the mocked finalize answers for the next PAGE_SECTION, by section id. */
    private volatile String sectionStatus = "COMPLETED";
    /** The AI service refuses the next PAGE_EDIT before the model runs (stage 3 "page_limit"). */
    private volatile boolean pageLimit;

    @BeforeEach
    void mockAi() {
        when(ai.capabilities()).thenReturn(json.createObjectNode()); // nothing on the host: no HOST provider row
        when(ai.pagesPlan(any())).thenReturn(json.readTree("""
                {"guard":{"action":"ALLOW","categories":[],"refusal":null},"plan":%s}""".formatted(PLAN)));
        when(ai.prepare(any())).thenAnswer(inv -> {
            JsonNode req = inv.getArgument(0);
            if ("MESSAGE".equals(req.path("task").asString())) {
                String said = req.path("input").path("content").asString("");
                String previous = req.path("previousAnswer").path("messageId").asString("");
                if (said.equals("in khmer")) {
                    return Flux.just(new AiEvent("answer", json.readTree("""
                            {"content":"ទន្លេ [1]","originalContent":"Rivers [1]","translations":{},
                             "sources":[{"n":1,"kind":"WEB","title":"Rivers","url":"https://a.org","snippet":"s"}],
                             "fromMessageId":"%s","context":{"pipeline":"CHAT"},"guardEvents":[]}"""
                            .formatted(previous))));
                }
                if (said.equals("make me a document with everything")) {
                    return Flux.just(new AiEvent("page", json.readTree("""
                            {"action":"CREATE","fromChat":{"title":"What is the Mekong"},
                             "content":"I made a page from this chat.","originalContent":null,"translations":null,
                             "suggestions":[],"context":{"pipeline":"CHAT"},"guardEvents":[]}""")));
                }
                if (said.startsWith("make me a document")) {
                    String id = said.endsWith("of another") ? UUID.randomUUID().toString() : previous;
                    return Flux.just(new AiEvent("page", json.readTree("""
                            {"action":"CREATE","fromMessage":{"messageId":"%s","title":"River notes"},
                             "content":"I made a page from that answer.","originalContent":null,"translations":null,
                             "suggestions":[],"context":{"pipeline":"CHAT"},"guardEvents":[]}""".formatted(id))));
                }
                return Flux.just(new AiEvent("page", json.readTree("""
                        {"action":"CREATE","request":"write an essay about rivers","plan":%s,
                         "content":"I started a page for you.","originalContent":null,"translations":null,
                         "suggestions":[],"context":{"pipeline":"CHAT"},"guardEvents":[]}""".formatted(PLAN))));
            }
            if (pageLimit && "PAGE_EDIT".equals(req.path("task").asString())) {
                return Flux.just(new AiEvent("blocked", json.readTree("""
                        {"action":"BLOCK","categories":["page_limit"],"content":"Select a shorter passage.",
                         "originalContent":null,"translations":null,"guardEvents":[],
                         "context":{"pipeline":null,"inputGuard":{"action":"ALLOW","categories":[]}}}""")));
            }
            return Flux.just(new AiEvent("prepared", json.readTree("""
                    {"messages":[{"role":"user","content":"x"}],"params":{},"outputSchema":null,"modelProfile":{},
                     "clientGuard":{},"context":{"pipeline":"CHAT"}}""")));
        });
        when(ai.finalizeTurn(any())).thenAnswer(inv -> {
            JsonNode req = inv.getArgument(0);
            JsonNode page = req.path("taskInput").path("page");
            assertThat(page.path("id").asString()).isNotBlank();
            if ("PAGE_OUTLINE".equals(req.path("task").asString())) {
                return json.readTree("""
                        {"status":"COMPLETED","notice":null,"guardEvents":[],"data":{"title":"All about rivers",
                         "sections":[{"title":"Sources","brief":"a","points":[]},{"title":"Floods","brief":"b","points":[]},
                                     {"title":"Deltas","brief":"c","points":[]}]}}""");
            }
            if ("PAGE_EDIT".equals(req.path("task").asString()) || "PAGE_CONTINUE".equals(req.path("task").asString())) {
                return json.readTree("""
                        {"status":"COMPLETED","notice":null,"guardEvents":[],"data":{"text":"Rivers are long.",
                         "title":null,"gist":null,"words":3,"join":"BLOCK","truncated":false,"unchanged":false,
                         "warnings":[],"removedUrls":0}}""");
            }
            if ("BLOCKED".equals(sectionStatus)) {
                return json.readTree("{\"status\":\"BLOCKED\",\"content\":\"I can't write that.\",\"guardEvents\":[]}");
            }
            return json.readTree("""
                    {"status":"COMPLETED","notice":"A note.","guardEvents":[],"data":{"text":"Rivers start in hills.",
                     "title":"Sources","gist":"Rivers start in hills.","words":4,"join":"BLOCK","truncated":false,
                     "unchanged":false,"warnings":[],"removedUrls":0}}""");
        });
    }

    private User register(String name) throws Exception {
        String email = name + "-" + UUID.randomUUID() + "@example.com";
        var res = mvc.perform(post("/api/auth/register").header("Origin", ORIGIN)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "\",\"email\":\"" + email + "\",\"password\":\"study2026\"}"))
                .andExpect(status().isCreated()).andReturn().getResponse();
        UUID id = UUID.fromString(json.readTree(res.getContentAsString()).path("user").path("id").asString());
        UUID provider = jdbc.queryForObject("""
                insert into model_providers (user_id, name, kind, model, model_profile, is_default, created_at)
                values (?, 'My Ollama', 'LOCAL_OLLAMA', 'qwen3.5:2b', cast('{"contextWindow":8192}' as jsonb), true, ?)
                returning id""", UUID.class, id, java.sql.Timestamp.from(Instant.now()));
        return new User(id, res.getCookie("access_token"), provider);
    }

    private ResultActions send(User u, MockHttpServletRequestBuilder b, String body) throws Exception {
        b.cookie(u.access()).header("Origin", ORIGIN);
        if (body != null) b.contentType(MediaType.APPLICATION_JSON).content(body);
        return mvc.perform(b);
    }

    private JsonNode body(ResultActions r) throws Exception {
        return json.readTree(r.andReturn().getResponse().getContentAsString());
    }

    private ResultActions startTurn(User u, String task, UUID pageId, String taskInput) throws Exception {
        return send(u, post("/api/harness/turns"), """
                {"task":"%s","providerId":"%s","target":{"type":"PAGE","id":"%s"},"taskInput":%s}"""
                .formatted(task, u.provider(), pageId, taskInput));
    }

    /** Starts a CLIENT page turn and waits until it is READY for the browser's answer. */
    private UUID readyTurn(User u, String task, UUID pageId, String taskInput) throws Exception {
        startTurn(u, task, pageId, taskInput).andExpect(status().isOk());
        long until = System.nanoTime() + 15_000_000_000L;
        while (System.nanoTime() < until) {
            List<UUID> open = jdbc.queryForList("select id from harness_turns where lock_key = ? and status = 'READY'",
                    UUID.class, "page:" + pageId);
            if (!open.isEmpty()) return open.getFirst();
            Thread.sleep(20);
        }
        throw new AssertionError("the turn never became READY");
    }

    private ResultActions complete(User u, UUID turnId) throws Exception {
        return send(u, post("/api/harness/turns/" + turnId + "/complete"),
                "{\"content\":\"model text\",\"finishReason\":\"STOP\",\"stats\":{},\"attempt\":1}");
    }

    private String turnStatus(UUID turnId) {
        return jdbc.queryForObject("select status from harness_turns where id = ?", String.class, turnId);
    }

    private String section(User u, UUID pageId, int index) throws Exception {
        return body(send(u, get("/api/pages/" + pageId), null)).path("writing").path("items").get(index)
                .path("status").asString();
    }

    @Test
    void writingOutlineSectionsStopAndDelete() throws Exception {
        User a = register("Dara");
        UUID pageId = UUID.fromString(body(send(a, post("/api/pages"), "{\"content\":\"intro\"}")
                .andExpect(status().isCreated())).path("id").asString());
        String url = "/api/pages/" + pageId;

        // A writing plan; the brief is planned by the AI service outside any transaction.
        send(a, post(url + "/writing"), "{\"brief\":\"an essay about rivers\"}").andExpect(status().isOk())
                .andExpect(jsonPath("$.writing.plan.topic").value("Rivers"))
                .andExpect(jsonPath("$.writing.items.length()").value(0));
        startTurn(a, "PAGE_SECTION", pageId, "{\"sectionId\":\"s1\",\"before\":\"\",\"groupId\":\"%s\"}"
                .formatted(UUID.randomUUID())).andExpect(status().isConflict())
                .andExpect(jsonPath("$.details.currentState").value("NO_PLAN"));

        // PAGE_OUTLINE (CLIENT): the outline lands in writing.
        UUID outline = readyTurn(a, "PAGE_OUTLINE", pageId, "{}");
        send(a, post(url + "/writing"), "{\"brief\":\"again\"}").andExpect(status().isConflict())
                .andExpect(jsonPath("$.details.currentState").value("AI_BUSY"));
        complete(a, outline).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("COMPLETED"))
                .andExpect(jsonPath("$.data.writing.title").value("All about rivers"))
                .andExpect(jsonPath("$.data.writing.items[2].id").value("s3"));

        // PAGE_SECTION s1 (CLIENT): saves during the turn are allowed and the proposal never touches the content.
        UUID group = UUID.randomUUID();
        UUID turn = readyTurn(a, "PAGE_SECTION", pageId,
                "{\"sectionId\":\"s1\",\"before\":\"intro\",\"groupId\":\"%s\"}".formatted(group));
        startTurn(a, "PAGE_SECTION", pageId, "{\"sectionId\":\"s2\",\"before\":\"\",\"groupId\":\"%s\"}"
                .formatted(group)).andExpect(status().isConflict());
        send(a, patch(url), "{\"expectedRevision\":0,\"content\":\"intro one\"}").andExpect(status().isOk());
        send(a, patch(url), "{\"expectedRevision\":1,\"content\":\"intro two\"}").andExpect(status().isOk());
        complete(a, turn).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("COMPLETED"))
                .andExpect(jsonPath("$.notice").value("A note."))
                .andExpect(jsonPath("$.data.unchanged").value(false))
                .andExpect(jsonPath("$.data.proposal.autoAccept").value(true))
                .andExpect(jsonPath("$.data.proposal.sectionId").value("s1"))
                .andExpect(jsonPath("$.data.proposal.anchor.kind").value("END"));
        send(a, get(url), null).andExpect(jsonPath("$.content").value("intro two"))
                .andExpect(jsonPath("$.revision").value(2)).andExpect(jsonPath("$.pendingProposals").value(1))
                .andExpect(jsonPath("$.writing.items[0].status").value("READY"))
                .andExpect(jsonPath("$.writing.items[0].gist").value("Rivers start in hills."))
                .andExpect(jsonPath("$.writingProgress.ready").value(1))
                .andExpect(jsonPath("$.aiBusy").value(false));

        // Another group while this one waits for review: 409 REVIEW. The same group may go on.
        startTurn(a, "PAGE_SECTION", pageId, "{\"sectionId\":\"s2\",\"before\":\"\",\"groupId\":\"%s\"}"
                .formatted(UUID.randomUUID())).andExpect(status().isConflict())
                .andExpect(jsonPath("$.details.currentState").value("REVIEW"));

        // A blocked section marks its item FAILED.
        sectionStatus = "BLOCKED";
        UUID blocked = readyTurn(a, "PAGE_SECTION", pageId,
                "{\"sectionId\":\"s2\",\"before\":\"\",\"groupId\":\"%s\"}".formatted(group));
        complete(a, blocked).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("BLOCKED"))
                .andExpect(jsonPath("$.notice").value("I can't write that."));
        assertThat(section(a, pageId, 1)).isEqualTo("FAILED");
        sectionStatus = "COMPLETED";

        // Stop cancels the open turn; the item stays EMPTY.
        UUID stopped = readyTurn(a, "PAGE_SECTION", pageId,
                "{\"sectionId\":\"s3\",\"before\":\"\",\"groupId\":\"%s\"}".formatted(group));
        send(a, post(url + "/ai/stop"), null).andExpect(status().isOk()).andExpect(jsonPath("$.aiBusy").value(false));
        assertThat(turnStatus(stopped)).isEqualTo("CANCELLED");
        assertThat(section(a, pageId, 2)).isEqualTo("EMPTY");

        // The outline can be edited: skip s3, rename the failed s2; a READY item cannot change.
        send(a, patch(url + "/writing"), "{\"skip\":[\"s3\"],\"rename\":[{\"id\":\"s2\",\"title\":\"Big floods\"}]}")
                .andExpect(status().isOk()).andExpect(jsonPath("$.writing.items[2].status").value("SKIPPED"))
                .andExpect(jsonPath("$.writing.items[1].title").value("Big floods"));
        send(a, patch(url + "/writing"), "{\"skip\":[\"s1\"]}").andExpect(status().isConflict())
                .andExpect(jsonPath("$.details.currentState").value("READY"));

        // Delete with a turn open: the turn is cancelled, its kept page text cleared, the page gone.
        UUID open = readyTurn(a, "PAGE_SECTION", pageId,
                "{\"sectionId\":\"s2\",\"before\":\"private words\",\"groupId\":\"%s\"}".formatted(group));
        send(a, delete(url), null).andExpect(status().isNoContent());
        assertThat(turnStatus(open)).isEqualTo("CANCELLED");
        assertThat(jdbc.queryForObject("select count(*) from harness_turns where target_id = ? "
                + "and request -> 'taskInput' ->> 'before' is not null", Integer.class, pageId)).isZero();
        send(a, get(url), null).andExpect(status().isNotFound());
        complete(a, open).andExpect(status().is4xxClientError());
    }

    /** QA: a written section that is rejected or goes stale was stuck READY with no text in the page. */
    @Test
    void aRejectedOrStaleSectionCanBeWrittenAgain() throws Exception {
        User a = register("Sophea");
        UUID pageId = UUID.fromString(body(send(a, post("/api/pages"), "{\"content\":\"\"}")
                .andExpect(status().isCreated())).path("id").asString());
        String url = "/api/pages/" + pageId;
        send(a, post(url + "/writing"), "{\"brief\":\"an essay about rivers\"}").andExpect(status().isOk());
        complete(a, readyTurn(a, "PAGE_OUTLINE", pageId, "{}")).andExpect(status().isOk());
        UUID group = UUID.randomUUID();
        String s1 = "{\"sectionId\":\"s1\",\"before\":\"\",\"groupId\":\"%s\"}".formatted(group);

        // A messageId that is not one of the caller's messages is refused before any generation.
        startTurn(a, "PAGE_SECTION", pageId, s1.replace("}", ",\"messageId\":\"%s\"}".formatted(UUID.randomUUID())))
                .andExpect(status().isNotFound());

        // Rejected: s1 goes back to EMPTY and can be written again.
        String proposal = body(complete(a, readyTurn(a, "PAGE_SECTION", pageId, s1)).andExpect(status().isOk()))
                .path("data").path("proposal").path("id").asString();
        assertThat(section(a, pageId, 0)).isEqualTo("READY");
        int rev = body(send(a, get(url), null)).path("revision").asInt();
        send(a, patch(url), "{\"expectedRevision\":%d,\"resolve\":[{\"id\":\"%s\",\"outcome\":\"REJECTED\"}]}"
                .formatted(rev, proposal)).andExpect(status().isOk());
        send(a, get(url), null).andExpect(jsonPath("$.writing.items[0].status").value("EMPTY"))
                .andExpect(jsonPath("$.writing.items[0].gist").isEmpty());

        // Stale after a restore: the same.
        complete(a, readyTurn(a, "PAGE_SECTION", pageId, s1)).andExpect(status().isOk());
        assertThat(section(a, pageId, 0)).isEqualTo("READY");
        UUID version = UUID.fromString(body(send(a, post(url + "/versions"), "{\"reason\":\"MANUAL\"}")
                .andExpect(status().is2xxSuccessful())).path("id").asString());
        rev = body(send(a, get(url), null)).path("revision").asInt();
        send(a, post(url + "/versions/" + version + "/restore"), "{\"expectedRevision\":%d}".formatted(rev))
                .andExpect(status().isOk());
        assertThat(section(a, pageId, 0)).isEqualTo("EMPTY");
        send(a, patch(url + "/writing"), "{\"skip\":[\"s1\"]}").andExpect(status().isOk())
                .andExpect(jsonPath("$.writing.items[0].status").value("SKIPPED"));

        // Retention (QA): after 7 days the kept page text, the person's own words and the prepared prompt are gone.
        jdbc.update("""
                update harness_turns set completed_at = now() - interval '8 days',
                       prepared_messages = cast('[{"role":"user","content":"private"}]' as jsonb),
                       request = jsonb_set(jsonb_set(request, '{taskInput,instruction}', '"shorter"'),
                                           '{taskInput,section}', '{"title":"T","about":"private about"}')
                 where target_type = 'PAGE' and target_id = ?""", pageId);
        int cleared = tx.execute(st -> turnRepo.clearOldPageText(Instant.now().minusSeconds(7 * 86_400)));
        assertThat(cleared).isPositive();
        assertThat(jdbc.queryForObject("""
                select count(*) from harness_turns where target_id = ? and (prepared_messages is not null
                    or jsonb_exists(request -> 'taskInput', 'instruction')
                    or jsonb_exists(request -> 'taskInput', 'before')
                    or jsonb_exists(request -> 'taskInput' -> 'section', 'about'))""", Integer.class, pageId))
                .isZero();
        assertThat(jdbc.queryForObject("select count(*) from harness_turns where target_id = ? "
                + "and request -> 'taskInput' -> 'section' ->> 'title' = 'T'", Integer.class, pageId)).isPositive();
    }

    @Test
    void editContinueReviewAndTranslate() throws Exception {
        User a = register("Bopha");
        UUID pageId = UUID.fromString(body(send(a, post("/api/pages"), "{\"content\":\"Rivers are long.\"}")
                .andExpect(status().isCreated())).path("id").asString());
        String url = "/api/pages/" + pageId;
        UUID group = UUID.randomUUID();
        String edit = """
                {"op":"SHORTEN","text":"Rivers are long.","before":"","after":"","groupId":"%s",
                 "anchor":{"kind":"RANGE","quote":"Rivers are long.","prefix":"","suffix":"","inline":false}}"""
                .formatted(group);

        // PAGE_EDIT (CLIENT): two saves while it runs; the proposal is stored anyway.
        UUID turn = readyTurn(a, "PAGE_EDIT", pageId, edit);
        send(a, patch(url), "{\"expectedRevision\":0,\"content\":\"Rivers are very long.\"}")
                .andExpect(status().isOk());
        send(a, patch(url), "{\"expectedRevision\":1,\"content\":\"Rivers are very, very long.\"}")
                .andExpect(status().isOk());
        JsonNode done = body(complete(a, turn).andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("COMPLETED")).andExpect(jsonPath("$.data.unchanged").value(false))
                .andExpect(jsonPath("$.data.proposal.kind").value("EDIT"))
                .andExpect(jsonPath("$.data.proposal.op").value("SHORTEN"))
                .andExpect(jsonPath("$.data.proposal.autoAccept").value(false)));
        String editProposal = done.path("data").path("proposal").path("id").asString();
        send(a, get(url), null).andExpect(jsonPath("$.content").value("Rivers are very, very long."))
                .andExpect(jsonPath("$.revision").value(2)).andExpect(jsonPath("$.pendingProposals").value(1));

        // R3: a new group while one waits is refused before the stream.
        startTurn(a, "PAGE_CONTINUE", pageId, """
                {"before":"Rivers are long.","anchor":{"kind":"END"},"groupId":"%s"}""".formatted(UUID.randomUUID()))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.details.currentState").value("REVIEW"));

        // A resolve-only PATCH (no content, no expectedRevision) rejects it: the page is never stuck in review.
        send(a, patch(url), "{\"resolve\":[{\"id\":\"%s\",\"outcome\":\"REJECTED\"}]}".formatted(editProposal))
                .andExpect(status().isOk());
        send(a, get(url), null).andExpect(jsonPath("$.pendingProposals").value(0));

        // PAGE_CONTINUE (CLIENT) with a new group.
        UUID group2 = UUID.randomUUID();
        UUID cont = readyTurn(a, "PAGE_CONTINUE", pageId, """
                {"before":"Rivers are long.","anchor":{"kind":"END"},"groupId":"%s"}""".formatted(group2));
        complete(a, cont).andExpect(status().isOk()).andExpect(jsonPath("$.data.proposal.kind").value("CONTINUE"))
                .andExpect(jsonPath("$.data.proposal.anchor.kind").value("END"));

        // Translate: preview stores nothing; a stored one joins group2; the AI service down is 503.
        when(ai.translate(anyString(), anyString(), anyString())).thenReturn(json.readTree("{\"text\":\"ទន្លេ\"}"));
        send(a, post(url + "/translate"), "{\"text\":\"Rivers\",\"target\":\"KM\",\"preview\":true}")
                .andExpect(status().isOk()).andExpect(jsonPath("$.text").value("ទន្លេ"));
        String range = "{\"kind\":\"RANGE\",\"quote\":\"Rivers\",\"prefix\":\"\",\"suffix\":\"\",\"inline\":true}";
        send(a, post(url + "/translate"), """
                {"text":"Rivers","target":"KM","anchor":%s,"groupId":"%s"}""".formatted(range, group2))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.kind").value("TRANSLATE"))
                .andExpect(jsonPath("$.join").value("INLINE"))
                .andExpect(jsonPath("$.warnings[0]").value("MACHINE_TRANSLATED"));
        send(a, post(url + "/translate"), """
                {"text":"Rivers","target":"KM","anchor":%s,"groupId":"%s"}""".formatted(range, UUID.randomUUID()))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.details.currentState").value("REVIEW"));
        when(ai.translate(anyString(), anyString(), anyString())).thenThrow(AiServiceException.unavailable());
        send(a, post(url + "/translate"), """
                {"text":"Rivers","target":"KM","anchor":%s,"groupId":"%s"}""".formatted(range, group2))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("AI_SERVICE_UNAVAILABLE"));
        send(a, get(url), null).andExpect(jsonPath("$.pendingProposals").value(2));

        // A request the AI service refuses before the model (category page_limit): a clean BLOCKED end with the
        // fixed text as the refusal, no proposal, no guard event, metrics not marked as an input-guard block, and
        // the page lock released.
        pageLimit = true;
        MvcResult refused = startTurn(a, "PAGE_EDIT", pageId, edit.replace(group.toString(), group2.toString()))
                .andExpect(status().isOk()).andReturn();
        long until = System.nanoTime() + 15_000_000_000L;
        UUID blocked = null;
        while (blocked == null && System.nanoTime() < until) {
            List<UUID> ids = jdbc.queryForList("select id from harness_turns where lock_key = ? and status = 'BLOCKED'",
                    UUID.class, "page:" + pageId);
            if (!ids.isEmpty()) blocked = ids.getFirst();
            else Thread.sleep(20);
        }
        assertThat(blocked).as("the refused turn ends BLOCKED").isNotNull();
        // The row is saved a moment before the terminal event is written to the stream.
        String stream = refused.getResponse().getContentAsString();
        while (!stream.contains("event:blocked") && System.nanoTime() < until) {
            Thread.sleep(20);
            stream = refused.getResponse().getContentAsString();
        }
        assertThat(stream).contains("event:blocked").contains("Select a shorter passage.").contains("page_limit");
        assertThat(jdbc.queryForObject("select count(*) from page_proposals where turn_id = ?", Integer.class,
                blocked)).isZero();
        assertThat(jdbc.queryForObject("select count(*) from guard_events where turn_id = ?", Integer.class,
                blocked)).isZero();
        assertThat(jdbc.queryForObject("select guard_input_action from turn_metrics where turn_id = ?",
                String.class, blocked)).isEqualTo("ALLOW");
        send(a, get(url), null).andExpect(jsonPath("$.pendingProposals").value(2));
        pageLimit = false;
        UUID after = readyTurn(a, "PAGE_EDIT", pageId, edit.replace(group.toString(), group2.toString()));
        complete(a, after).andExpect(status().isOk()).andExpect(jsonPath("$.data.proposal.kind").value("EDIT"));
    }

    /** A MESSAGE turn's whole stream, waiting for its terminal event. */
    private String messageTurn(User u, UUID chat, String content) throws Exception {
        MvcResult r = send(u, post("/api/harness/turns"), """
                {"task":"MESSAGE","providerId":"%s","chatId":"%s","content":"%s","page":{"mode":"AUTO"}}"""
                .formatted(u.provider(), chat, content)).andExpect(status().isOk()).andReturn();
        long until = System.nanoTime() + 15_000_000_000L;
        String stream = r.getResponse().getContentAsString();
        while (!stream.contains("event:done") && !stream.contains("event:error") && System.nanoTime() < until) {
            Thread.sleep(20);
            stream = r.getResponse().getContentAsString();
        }
        return stream;
    }

    private JsonNode event(String stream, String name) {
        int at = stream.indexOf("event:" + name + "\ndata:");
        assertThat(at).as(name).isNotNegative();
        int from = at + ("event:" + name + "\ndata:").length();
        return json.readTree(stream.substring(from, stream.indexOf('\n', from)));
    }

    @Test
    void aChatAnswerOpensAPageAndOthersCannotUseIt() throws Exception {
        User a = register("Sophea");
        UUID chat = UUID.fromString(body(send(a, post("/api/chats"), "{\"tab\":\"CHAT\"}")
                .andExpect(status().isCreated())).path("id").asString());
        String first = messageTurn(a, chat, "write an essay about rivers");
        // QA: the page reply reached the browser with createdAt null (saved without a flush).
        assertThat(event(first, "turn").path("userMessage").path("createdAt").asString()).isNotBlank();
        assertThat(event(first, "done").path("message").path("createdAt").asString()).isNotBlank();

        JsonNode page = event(first, "done").path("message").path("meta").path("page");
        assertThat(page.path("action").asString()).isEqualTo("CREATE");
        UUID pageId = UUID.fromString(page.path("pageId").asString());
        send(a, get("/api/pages/" + pageId), null).andExpect(status().isOk())
                .andExpect(jsonPath("$.origin").value("CHAT")).andExpect(jsonPath("$.chatId").value(chat.toString()))
                .andExpect(jsonPath("$.title").value("Rivers")).andExpect(jsonPath("$.titleSource").value("DEFAULT"))
                .andExpect(jsonPath("$.writing.plan.single").value(false));

        // EDIT needs the caller's own page; another person's page is 404.
        User b = register("Vanna");
        UUID chatB = UUID.fromString(body(send(b, post("/api/chats"), "{\"tab\":\"CHAT\"}")
                .andExpect(status().isCreated())).path("id").asString());
        send(b, post("/api/harness/turns"), """
                {"task":"MESSAGE","providerId":"%s","chatId":"%s","content":"shorten it","page":{"mode":"EDIT",
                 "pageId":"%s"}}""".formatted(b.provider(), chatB, pageId)).andExpect(status().isNotFound());
        send(b, post("/api/harness/turns"), """
                {"task":"MESSAGE","providerId":"%s","chatId":"%s","content":"shorten it","page":{"mode":"EDIT"}}"""
                .formatted(b.provider(), chatB)).andExpect(status().isBadRequest());
        startTurn(b, "PAGE_OUTLINE", pageId, "{}").andExpect(status().isNotFound());
        send(b, post("/api/pages/" + pageId + "/ai/stop"), null).andExpect(status().isNotFound());

        // "in khmer": answered in code (`answer`), no model call; saved with its sources and what it translates.
        UUID firstAnswer = UUID.fromString(event(first, "done").path("message").path("id").asString());
        JsonNode km = event(messageTurn(a, chat, "in khmer"), "done");
        assertThat(km.path("status").asString()).isEqualTo("COMPLETED");
        assertThat(km.path("message").path("createdAt").asString()).isNotBlank();
        assertThat(km.path("message").path("content").asString()).isEqualTo("ទន្លេ [1]");
        assertThat(km.path("message").path("meta").path("translatedFrom").asString()).isEqualTo(firstAnswer.toString());
        assertThat(km.path("message").path("meta").path("sources").get(0).path("url").asString())
                .isEqualTo("https://a.org");

        // "make me a document": a MESSAGE page from that answer (its English text and sources), no writing state.
        JsonNode doc = event(messageTurn(a, chat, "make me a document"), "done");
        UUID fromAnswer = UUID.fromString(doc.path("message").path("meta").path("page").path("pageId").asString());
        assertThat(doc.path("message").path("createdAt").asString()).isNotBlank();
        send(a, get("/api/pages/" + fromAnswer), null).andExpect(status().isOk())
                .andExpect(jsonPath("$.origin").value("MESSAGE")).andExpect(jsonPath("$.chatId").value(chat.toString()))
                .andExpect(jsonPath("$.sourceMessageId").value(km.path("message").path("id").asString()))
                .andExpect(jsonPath("$.title").value("River notes")).andExpect(jsonPath("$.content").value("Rivers [1]"))
                .andExpect(jsonPath("$.sources[0].url").value("https://a.org")).andExpect(jsonPath("$.writing").isEmpty());

        // A message id that is not an answer of this chat: the turn fails, no page.
        long pagesBefore = jdbc.queryForObject("select count(*) from pages where user_id = ?", Long.class, a.id());
        String bad = messageTurn(a, chat, "make me a document of another");
        assertThat(event(bad, "error").path("code").asString()).isEqualTo("INTERNAL_ERROR");
        assertThat(jdbc.queryForObject("select count(*) from pages where user_id = ?", Long.class, a.id()))
                .isEqualTo(pagesBefore);

        // "with everything": one page from every answer of the branch, sources merged and renumbered.
        UUID chat2 = UUID.fromString(body(send(a, post("/api/chats"), "{\"tab\":\"CHAT\"}")
                .andExpect(status().isCreated())).path("id").asString());
        UUID q1 = UUID.randomUUID();
        UUID a1 = UUID.randomUUID();
        UUID q2 = UUID.randomUUID();
        UUID a2 = UUID.randomUUID();
        jdbc.update("insert into messages (id, chat_id, role, content, created_at) values (?, ?, 'USER', "
                + "'what is the mekong?', now() - interval '4 minutes')", q1, chat2);
        jdbc.update("insert into messages (id, chat_id, parent_id, role, content, meta, created_at) values (?, ?, ?, "
                + "'ASSISTANT', 'Long [1].', cast(? as jsonb), now() - interval '3 minutes')", a1, chat2, q1,
                "{\"sources\":[{\"n\":1,\"kind\":\"WEB\",\"title\":\"A\",\"url\":\"https://a.org\"}]}");
        jdbc.update("insert into messages (id, chat_id, parent_id, role, content, created_at) values (?, ?, ?, 'USER', "
                + "'and the tonle sap?', now() - interval '2 minutes')", q2, chat2, a1);
        jdbc.update("insert into messages (id, chat_id, parent_id, role, content, meta, created_at) values (?, ?, ?, "
                + "'ASSISTANT', 'A lake [1][2].', cast(? as jsonb), now() - interval '1 minute')", a2, chat2, q2,
                "{\"sources\":[{\"n\":1,\"kind\":\"WEB\",\"title\":\"B\",\"url\":\"https://b.org\"},"
                        + "{\"n\":2,\"kind\":\"WEB\",\"title\":\"A\",\"url\":\"https://a.org\"}]}");
        jdbc.update("update chats set active_leaf_id = ? where id = ?", a2, chat2);
        JsonNode all = event(messageTurn(a, chat2, "make me a document with everything"), "done");
        UUID allPage = UUID.fromString(all.path("message").path("meta").path("page").path("pageId").asString());
        send(a, get("/api/pages/" + allPage), null).andExpect(jsonPath("$.origin").value("MESSAGE"))
                .andExpect(jsonPath("$.title").value("What is the Mekong"))
                .andExpect(jsonPath("$.sourceMessageId").value(a2.toString()))
                .andExpect(jsonPath("$.content").value(
                        "## What is the mekong?\n\nLong [1].\n\n## And the tonle sap?\n\nA lake [2][1]."))
                .andExpect(jsonPath("$.sources.length()").value(2))
                .andExpect(jsonPath("$.sources[1].url").value("https://b.org"));
    }
}
