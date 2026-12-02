package com.learnai.harness;

import com.learnai.client.AiEvent;
import com.learnai.client.AiServiceClient;
import com.learnai.config.AppProperties;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.enums.GenerationSide;
import com.learnai.entity.enums.ProviderKind;
import com.learnai.entity.enums.Task;
import com.learnai.entity.enums.TurnStatus;
import com.learnai.harness.task.TaskHandler;
import com.learnai.harness.task.TaskHandlers;
import com.learnai.mapper.MessageMapper;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.repository.MessageRepository;
import com.learnai.service.ProviderService;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import reactor.core.publisher.Flux;
import tools.jackson.databind.JsonNode;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.props;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** `status` events reach the client with `stage`, `detail` and the live web-search view only, within the caps. */
class StatusRelayTest {

    private static JsonNode relayed(String aiEvent) {
        return StatusRelay.publicStatus(JSON.readTree(aiEvent), JSON);
    }

    @Test
    void aPlainStatusKeepsItsShape() {
        assertThat(relayed("""
                {"stage":"SEARCHING"}""")).isEqualTo(JSON.readTree("""
                {"stage":"SEARCHING"}"""));
        assertThat(relayed("""
                {"stage":"QUEUED","detail":"2"}""")).isEqualTo(JSON.readTree("""
                {"stage":"QUEUED","detail":"2"}"""));
    }

    @Test
    void theWebViewPassesWithItsKnownKeysOnly() {
        assertThat(relayed("""
                {"stage":"READING","debug":"x","web":{"query":"independence monument architect","url":"http://a/b",
                 "results":[{"title":"Independence Monument","domain":"en.wikipedia.org","url":"https://en.wikipedia.org/x",
                             "snippet":"page text"}],
                 "page":{"index":0,"total":1,"title":"Independence Monument","domain":"en.wikipedia.org",
                         "state":"OPENING","text":"page text"}}}""")).isEqualTo(JSON.readTree("""
                {"stage":"READING","web":{"query":"independence monument architect",
                 "results":[{"title":"Independence Monument","domain":"en.wikipedia.org"}],
                 "page":{"index":0,"total":1,"title":"Independence Monument","domain":"en.wikipedia.org",
                         "state":"OPENING"}}}"""));
    }

    @Test
    void atMostEightResultsAndTitlesOfAtMost120Characters() {
        StringBuilder results = new StringBuilder();
        for (int i = 0; i < 10; i++) {
            results.append(i == 0 ? "" : ",").append("{\"title\":\"").append("t".repeat(130)).append(i)
                    .append("\",\"domain\":\"site").append(i).append(".org\"}");
        }
        JsonNode web = relayed("{\"stage\":\"SEARCHING\",\"web\":{\"results\":[" + results + "]}}").path("web");

        assertThat(web.path("results").size()).isEqualTo(StatusRelay.MAX_RESULTS);
        assertThat(web.path("results").get(7).path("domain").asString()).isEqualTo("site7.org");
        for (JsonNode r : web.path("results")) assertThat(r.path("title").asString()).hasSize(120);
        assertThat(relayed("{\"stage\":\"READING\",\"web\":{\"page\":{\"index\":7,\"total\":8,\"title\":\""
                + "p".repeat(200) + "\",\"domain\":\"x.org\",\"state\":\"READ\"}}}")
                .path("web").path("page").path("title").asString()).hasSize(120);
    }

    @Test
    void titlesArePlainTextAndCutWithoutSplittingACharacter() {
        JsonNode r = relayed("""
                {"stage":"SEARCHING","web":{"query":"cats\\n on\\tsofas","results":[
                 {"title":"Line one\\nline\\u0007 two\\u0000","domain":"a.org"},{"domain":"b.org"},"not an object"]}}""")
                .path("web");
        assertThat(r.path("query").asString()).isEqualTo("cats on sofas");
        assertThat(r.path("results").get(0).path("title").asString()).isEqualTo("Line one line two");
        // entries stay in place so page.index still points at the right row
        assertThat(r.path("results").get(1)).isEqualTo(JSON.readTree("""
                {"title":"","domain":"b.org"}"""));
        assertThat(r.path("results").get(2)).isEqualTo(JSON.readTree("""
                {"title":"","domain":""}"""));
        // a character outside the BMP (two UTF-16 units) is never cut in half
        String title = StatusRelay.text(JSON.valueToTree("😀".repeat(130)), StatusRelay.MAX_TITLE);
        assertThat(title.codePointCount(0, title.length())).isEqualTo(120);
        assertThat(title).isEqualTo("😀".repeat(120));
    }

    @Test
    void aPageWithAnUnknownStateOrNoNumbersIsDropped() {
        assertThat(relayed("""
                {"stage":"READING","web":{"page":{"index":1,"total":3,"title":"t","domain":"d","state":"CLICKED"}}}"""))
                .isEqualTo(JSON.readTree("""
                {"stage":"READING"}"""));
        assertThat(relayed("""
                {"stage":"READING","web":{"page":{"index":"1","total":3,"title":"t","domain":"d","state":"READ"}}}"""))
                .isEqualTo(JSON.readTree("""
                {"stage":"READING"}"""));
        assertThat(relayed("""
                {"stage":"READING","web":"not an object"}""")).isEqualTo(JSON.readTree("""
                {"stage":"READING"}"""));
    }

    @Test
    void invisibleCharactersAreDroppedFromQueryTitlesAndDomains() {
        // bidi override U+202E, isolates U+2066-2069, zero-width space U+200B, a tag character, line/paragraph separators
        JsonNode web = relayed("""
                {"stage":"READING","web":{"query":"ca\u200Bts\u2028on sofas",
                 "results":[{"title":"\u202Etxt.exe\u2066 Good\u2069 title\uDB40\uDC41\u2029end","domain":"a\u200B.org"}],
                 "page":{"index":0,"total":1,"title":"\u2067x\u2068y","domain":"b.org","state":"READ"}}}""").path("web");
        assertThat(web.path("query").asString()).isEqualTo("cats on sofas");
        assertThat(web.path("results").get(0).path("title").asString()).isEqualTo("txt.exe Good title end");
        assertThat(web.path("results").get(0).path("domain").asString()).isEqualTo("a.org");
        assertThat(web.path("page").path("title").asString()).isEqualTo("xy");
    }

    @Test
    void aDomainIsKeptOnlyWhenItIsAValidHostName() {
        for (String ok : List.of("en.wikipedia.org", "xn--y9a3aq.am", "localhost", "a-b.c0.org")) {
            assertThat(StatusRelay.domain(JSON.valueToTree(ok))).as(ok).isEqualTo(ok);
        }
        for (String bad : List.of("https://a.org/x", "a.org/path", "a b.org", "-a.org", "a-.org", "a..org", "a.org.",
                "user@a.org", "a.org:8080", "ក.org", "a".repeat(64) + ".org", "<b>a.org</b>")) {
            assertThat(StatusRelay.domain(JSON.valueToTree(bad))).as(bad).isEmpty();
        }
        assertThat(StatusRelay.domain(JSON.valueToTree(42))).isEmpty();
    }

    @Test
    void aPageIsKeptOnlyWithAnIndexInsideAtMostEightPages() {
        String page = """
                {"stage":"READING","web":{"page":{"index":%d,"total":%d,"title":"t","domain":"d.org","state":"READ"}}}""";
        assertThat(relayed(page.formatted(0, 1)).path("web").path("page").isObject()).isTrue();
        assertThat(relayed(page.formatted(7, 8)).path("web").path("page").isObject()).isTrue();
        for (int[] bad : new int[][] {{-1, 3}, {3, 3}, {4, 3}, {8, 9}, {0, 0}, {0, 9}}) {
            assertThat(relayed(page.formatted(bad[0], bad[1]))).as(bad[0] + " of " + bad[1])
                    .isEqualTo(JSON.readTree("""
                            {"stage":"READING"}"""));
        }
    }

    @Test
    void onlyAKnownStageIsRelayed() {
        assertThat(relayed("""
                {"stage":"VERIFYING_SOURCES"}""")).isEqualTo(JSON.readTree("""
                {"stage":"VERIFYING_SOURCES"}"""));
        assertThat(relayed("""
                {"stage":"HACKING","detail":"2"}""")).isEqualTo(JSON.readTree("""
                {"detail":"2"}"""));
        assertThat(relayed("""
                {"stage":3}""")).isEqualTo(JSON.createObjectNode());
    }

    // ------------------------------------------------------------------ through the turn runner

    @Test
    void theRunnerRelaysEveryStatusEventThroughTheFilter() {
        UUID user = UUID.randomUUID();
        HarnessTurnRepository turns = mock(HarnessTurnRepository.class);
        TurnStore store = mock(TurnStore.class);
        TurnContext ctx = mock(TurnContext.class);
        ProviderService providers = mock(ProviderService.class);
        AiServiceClient ai = mock(AiServiceClient.class);
        TaskHandlers handlers = mock(TaskHandlers.class);
        AppProperties props = props();
        TurnRunner runner = new TurnRunner(turns, mock(ChatRepository.class), mock(MessageRepository.class), store,
                mock(TurnFinalizer.class), mock(TurnOutcomeService.class), new TurnRegistry(), ctx,
                mock(HistoryBuilder.class), providers, ai, mock(MessageMapper.class), JSON, props, handlers,
                mock(PageLink.class), mock(com.learnai.service.PageService.class));
        HarnessTurn turn = HarnessTurn.builder().id(UUID.randomUUID()).userId(user).providerId(UUID.randomUUID())
                .task(Task.TITLE).generation(GenerationSide.SERVER).status(TurnStatus.PREPARING)
                .expiresAt(Instant.now().plusSeconds(600)).build();
        when(turns.findById(turn.getId())).thenReturn(Optional.of(turn));
        when(providers.loadFresh(user, turn.getProviderId())).thenReturn(ModelProvider.builder()
                .id(turn.getProviderId()).userId(user).kind(ProviderKind.HOST).model("llama3.2").build());
        when(ctx.user(any())).thenReturn(JSON.createObjectNode());
        when(ctx.provider(any())).thenReturn(JSON.createObjectNode());
        TaskHandler title = mock(TaskHandler.class);
        when(title.taskInput(any())).thenReturn(JSON.createObjectNode());
        when(handlers.get(Task.TITLE)).thenReturn(Optional.of(title));
        when(store.fail(eq(turn.getId()), anyString(), any(TurnStatus[].class))).thenReturn(true);
        when(ai.prepare(any())).thenReturn(Flux.just(
                new AiEvent("status", JSON.readTree("""
                        {"stage":"SEARCHING","web":{"query":"monument","secret":"x"}}""")),
                new AiEvent("status", JSON.readTree("""
                        {"stage":"ROUTING","extra":1}""")),
                new AiEvent("error", JSON.readTree("""
                        {"code":"INTERNAL_ERROR","message":"stop here","retryable":true}"""))));
        SseWriter writer = mock(SseWriter.class);
        TurnRegistry.Handle h = new TurnRegistry.Handle();
        h.writer = writer;

        runner.run(turn.getId(), h);

        ArgumentCaptor<Object> data = ArgumentCaptor.forClass(Object.class);
        verify(writer, times(2)).send(eq("status"), data.capture());
        List<JsonNode> sent = data.getAllValues().stream().map(v -> (JsonNode) JSON.valueToTree(v)).toList();
        assertThat(sent).containsExactly(JSON.readTree("""
                {"stage":"SEARCHING","web":{"query":"monument"}}"""), JSON.readTree("""
                {"stage":"ROUTING"}"""));
    }
}
