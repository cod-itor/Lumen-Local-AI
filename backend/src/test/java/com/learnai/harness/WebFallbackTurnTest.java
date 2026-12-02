package com.learnai.harness;

import com.learnai.client.AiEvent;
import com.learnai.client.AiServiceClient;
import com.learnai.entity.Chat;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.Message;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.TurnMetrics;
import com.learnai.entity.enums.GenerationSide;
import com.learnai.entity.enums.MessageRole;
import com.learnai.entity.enums.MessageStatus;
import com.learnai.entity.enums.ProviderKind;
import com.learnai.entity.enums.Tab;
import com.learnai.entity.enums.Task;
import com.learnai.entity.enums.TurnStatus;
import com.learnai.harness.task.TaskHandlers;
import com.learnai.mapper.MessageMapper;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.GuardEventRepository;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.repository.MessageRepository;
import com.learnai.repository.TurnMetricsRepository;
import com.learnai.service.ProviderService;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.data.domain.Limit;
import org.springframework.transaction.PlatformTransactionManager;
import reactor.core.publisher.Flux;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.props;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Web search by default: a turn sent with `webSearch: true` whose search found nothing is answered as chat, with a
 * note at the end of the content and no sources. It is saved, sent back as history and regenerated like any answer,
 * and its metrics row says what happened to the search.
 */
class WebFallbackTurnTest {

    private static final UUID USER = UUID.randomUUID();
    private static final String ANSWER = """
            Vann Molyvann designed the Independence Monument in Phnom Penh.

            _No web sources were found for this answer; it comes from the model's own knowledge._""";

    private final HarnessTurnRepository turns = mock(HarnessTurnRepository.class);
    private final ChatRepository chats = mock(ChatRepository.class);
    private final MessageRepository messages = mock(MessageRepository.class);
    private final Chat chat = Chat.builder().id(UUID.randomUUID()).userId(USER).tab(Tab.CHAT).build();
    private final Message question = Message.builder().id(UUID.randomUUID()).chatId(chat.getId())
            .role(MessageRole.USER).content("Who designed the Independence Monument?")
            .meta(JSON.createObjectNode().put("task", "MESSAGE")).build();

    private static ObjectNode fallbackContext(String webOutcome) {
        ObjectNode c = (ObjectNode) JSON.readTree("""
                {"pipeline":"CHAT","inputLanguage":"EN","outputLanguage":"EN","sources":[],"tools":[],
                 "rulesVersion":"rules-test","metrics":{"topSim":null,"chunksUsed":0,"abstainedBeforeModel":false}}""");
        if (webOutcome != null) c.put("webOutcome", webOutcome);
        return c;
    }

    private HarnessTurn turn(String request, JsonNode context) {
        return HarnessTurn.builder().id(UUID.randomUUID()).userId(USER).chatId(chat.getId())
                .providerId(UUID.randomUUID()).providerKind(ProviderKind.HOST).model("llama3.2").task(Task.MESSAGE)
                .generation(GenerationSide.SERVER).status(TurnStatus.FINALIZING).userMessageId(question.getId())
                .request(JSON.readTree(request)).prepareContext(context).expiresAt(Instant.now().plusSeconds(600))
                .build();
    }

    @Test
    void theAnswerIsSavedCompleteWithItsNoteAndNoSources() {
        HarnessTurn t = turn("""
                {"task":"MESSAGE","content":"Who designed the Independence Monument?","webSearch":true}""",
                fallbackContext("NO_RESULTS"));
        when(turns.findForUpdate(t.getId())).thenReturn(Optional.of(t));
        when(chats.findForUpdate(chat.getId())).thenReturn(Optional.of(chat));
        when(messages.findById(question.getId())).thenReturn(Optional.of(question));
        when(messages.saveAndFlush(any())).thenAnswer(i -> i.getArgument(0));
        when(messages.findByChatIdOrderByCreatedAtAsc(eq(chat.getId()), any(Limit.class))).thenReturn(List.of(question));
        TurnStore store = new TurnStore(turns, chats, messages, mock(MessageMapper.class), JSON);

        store.applyMessage(t.getId(), List.of(TurnStatus.FINALIZING), TurnStatus.COMPLETED,
                new TurnStore.MessageResult(ANSWER, null, null, MessageStatus.COMPLETE, null, null, null, null,
                        "STOP", null), null);

        ArgumentCaptor<Message> saved = ArgumentCaptor.forClass(Message.class);
        verify(messages, atLeastOnce()).saveAndFlush(saved.capture());
        Message a = saved.getAllValues().stream().filter(m -> m.getRole() == MessageRole.ASSISTANT).findFirst()
                .orElseThrow();
        assertThat(a.getContent()).isEqualTo(ANSWER);
        assertThat(a.getStatus()).isEqualTo(MessageStatus.COMPLETE);
        assertThat(a.getParentId()).isEqualTo(question.getId());
        assertThat(a.getMeta().path("pipeline").asString()).isEqualTo("CHAT");
        assertThat(a.getMeta().path("sources").isArray()).isTrue();
        assertThat(a.getMeta().path("sources").isEmpty()).isTrue();
        assertThat(t.getStatus()).isEqualTo(TurnStatus.COMPLETED);
        assertThat(chat.getLastMessagePreview()).startsWith("Vann Molyvann designed");
    }

    @Test
    void theAnswerIsSentBackAsHistoryUnchanged() {
        // The AI service strips the note before the next prompt; the backend sends the saved content as it is.
        Message answer = Message.builder().id(UUID.randomUUID()).chatId(chat.getId()).parentId(question.getId())
                .role(MessageRole.ASSISTANT).content(ANSWER).status(MessageStatus.COMPLETE).build();
        when(messages.findByChatIdOrderByCreatedAtAsc(eq(chat.getId()), any(Limit.class)))
                .thenReturn(List.of(question, answer));

        HistoryBuilder.History h = new HistoryBuilder(messages).build(chat.getId(), answer.getId());

        assertThat(h.messages()).containsExactly(
                Map.of("role", "user", "content", "Who designed the Independence Monument?"),
                Map.of("role", "assistant", "content", ANSWER));
    }

    @Test
    void regeneratingItSearchesAgainWhenTheRegenerateAsksForWebSearch() {
        // webSearch comes from the regenerate request, not from the answer being replaced (which has no sources).
        HarnessTurn t = turn("""
                {"task":"MESSAGE","regenerateOf":"%s","webSearch":true}""".formatted(UUID.randomUUID()), null);
        t.setStatus(TurnStatus.PREPARING);
        AiServiceClient ai = mock(AiServiceClient.class);
        ProviderService providers = mock(ProviderService.class);
        TurnContext ctx = mock(TurnContext.class);
        HistoryBuilder history = mock(HistoryBuilder.class);
        TurnStore store = mock(TurnStore.class);
        when(turns.findById(t.getId())).thenReturn(Optional.of(t));
        when(chats.findById(chat.getId())).thenReturn(Optional.of(chat));
        when(messages.findById(question.getId())).thenReturn(Optional.of(question));
        when(providers.loadFresh(USER, t.getProviderId())).thenReturn(ModelProvider.builder().id(t.getProviderId())
                .userId(USER).kind(ProviderKind.HOST).model("llama3.2").build());
        when(ctx.user(any())).thenReturn(JSON.createObjectNode());
        when(ctx.provider(any())).thenReturn(JSON.createObjectNode());
        when(history.build(eq(chat.getId()), any())).thenReturn(new HistoryBuilder.History(List.of(), null));
        when(store.fail(eq(t.getId()), anyString(), any(TurnStatus[].class))).thenReturn(true);
        when(ai.prepare(any())).thenReturn(Flux.just(new AiEvent("error", JSON.readTree("""
                {"code":"INTERNAL_ERROR","message":"stop here","retryable":true}"""))));
        TurnRunner runner = new TurnRunner(turns, chats, messages, store, mock(TurnFinalizer.class),
                mock(TurnOutcomeService.class), new TurnRegistry(), ctx, history, providers, ai,
                mock(MessageMapper.class), JSON, props(), mock(TaskHandlers.class), mock(PageLink.class),
                mock(com.learnai.service.PageService.class));
        TurnRegistry.Handle h = new TurnRegistry.Handle();
        h.writer = mock(SseWriter.class);

        runner.run(t.getId(), h);

        ArgumentCaptor<JsonNode> req = ArgumentCaptor.forClass(JsonNode.class);
        verify(ai).prepare(req.capture());
        assertThat(req.getValue().path("input").path("webSearch").asBoolean()).isTrue();
        assertThat(req.getValue().path("input").path("content").asString())
                .isEqualTo("Who designed the Independence Monument?");
    }

    // ------------------------------------------------------------------ metrics

    private static final String ASKED = """
            {"task":"MESSAGE","content":"q","webSearch":true}""";

    private TurnMetrics metricsOf(String request, String webOutcome) {
        TurnMetricsRepository rows = mock(TurnMetricsRepository.class);
        TurnOutcomeService outcomes = new TurnOutcomeService(turns, rows, mock(GuardEventRepository.class),
                mock(TaskHandlers.class), mock(PlatformTransactionManager.class));
        HarnessTurn t = turn(request, fallbackContext(webOutcome));
        t.setStatus(TurnStatus.COMPLETED);
        when(turns.findById(t.getId())).thenReturn(Optional.of(t));
        outcomes.writeMetrics(t.getId(), null, null, "STOP");
        ArgumentCaptor<TurnMetrics> row = ArgumentCaptor.forClass(TurnMetrics.class);
        verify(rows).save(row.capture()); // always written, whatever the outcome
        return row.getValue();
    }

    @Test
    void metricsRecordThatTheSearchFoundNothing() {
        TurnMetrics m = metricsOf(ASKED, "NO_RESULTS");
        assertThat(m.getWebSearch()).isEqualTo("NO_RESULTS");
        assertThat(m.getPipeline()).isEqualTo("CHAT");
        assertThat(m.getChunksUsed()).isEqualTo((short) 0);
        assertThat(m.getStatus()).isEqualTo("COMPLETED");
    }

    @Test
    void metricsKeepEachKnownOutcome() {
        for (String o : List.of("SEARCHED", "SKIPPED", "UNAVAILABLE")) {
            assertThat(metricsOf(ASKED, o).getWebSearch()).as(o).isEqualTo(o);
        }
    }

    @Test
    void metricsHaveNoWebOutcomeWhenTheTurnDidNotAskForSearch() {
        assertThat(metricsOf("""
                {"task":"MESSAGE","content":"q","webSearch":false}""", "SEARCHED").getWebSearch()).isNull();
        assertThat(metricsOf("""
                {"task":"MESSAGE","content":"q"}""", "SEARCHED").getWebSearch()).isNull();
    }

    @Test
    void metricsHaveNoWebOutcomeWhenTheKeyIsAbsentOrUnknown() {
        assertThat(metricsOf(ASKED, null).getWebSearch()).isNull();
        assertThat(metricsOf(ASKED, "SOMETHING_TOO_LONG").getWebSearch()).isNull();
    }
}
