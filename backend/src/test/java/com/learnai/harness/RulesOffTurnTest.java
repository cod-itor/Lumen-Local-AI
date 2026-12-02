package com.learnai.harness;

import com.learnai.client.AiEvent;
import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.config.AppProperties;
import com.learnai.entity.Chat;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.Message;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.UserSettings;
import com.learnai.entity.enums.GenerationSide;
import com.learnai.entity.enums.MessageRole;
import com.learnai.entity.enums.MessageStatus;
import com.learnai.entity.enums.ProviderKind;
import com.learnai.entity.enums.Tab;
import com.learnai.entity.enums.Task;
import com.learnai.entity.enums.TurnStatus;
import com.learnai.harness.task.TaskHandler;
import com.learnai.harness.task.TaskHandlers;
import com.learnai.mapper.MessageMapper;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.repository.MessageRepository;
import com.learnai.repository.ModelProviderRepository;
import com.learnai.repository.UserSettingsRepository;
import com.learnai.service.ProviderService;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.data.domain.Limit;
import org.springframework.http.HttpStatus;
import reactor.core.publisher.Flux;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;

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
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Rules panel: the account's switched-off rules go to prepare, generate and finalize as `disabledRules` (never for a
 * Model Test case, never while switching is not allowed), and an answer made with rules off keeps `meta.rulesOff`.
 */
class RulesOffTurnTest {

    private static final UUID USER = UUID.randomUUID();
    private static final ArrayNode OFF = (ArrayNode) JSON.readTree("""
            ["guard.violence","style.house"]""");

    private final UserSettingsRepository settingsRepo = mock(UserSettingsRepository.class);

    private static AppProperties toggles(boolean on) {
        AppProperties p = props();
        return new AppProperties(p.publicUrl(), p.jwt(), p.aiService(), p.storageDir(), p.maxUploadMb(),
                p.userStorageQuotaMb(), new AppProperties.Harness(10, 32, false, false, "", on), p.adminEmails());
    }

    private static HarnessTurn turn(Task task) {
        return HarnessTurn.builder().id(UUID.randomUUID()).userId(USER).providerId(UUID.randomUUID())
                .providerKind(ProviderKind.HOST).model("llama3.2").task(task).generation(GenerationSide.SERVER)
                .status(TurnStatus.PREPARING).request(JSON.createObjectNode())
                .expiresAt(Instant.now().plusSeconds(600)).build();
    }

    private TurnContext context(boolean toggles, JsonNode stored) {
        when(settingsRepo.findById(USER)).thenReturn(Optional.of(UserSettings.builder().disabledRules(stored).build()));
        return new TurnContext(settingsRepo, JSON, toggles(toggles));
    }

    // ------------------------------------------------------------------ which ids a turn sends

    @Test
    void aTurnSendsTheAccountsSwitchedOffRules() {
        TurnContext ctx = context(true, OFF);
        for (Task task : List.of(Task.MESSAGE, Task.TITLE, Task.LEARN_STEP, Task.QUIZ, Task.IMAGE_PROMPT)) {
            assertThat(ctx.disabledRules(turn(task))).as(task.name()).isEqualTo(OFF);
        }
    }

    @Test
    void aModelTestCaseAlwaysRunsWithEveryRuleOn() {
        assertThat(context(true, OFF).disabledRules(turn(Task.EVAL_CASE))).isEmpty();
    }

    @Test
    void nothingIsSentWhileSwitchingIsNotAllowed() {
        assertThat(context(false, OFF).disabledRules(turn(Task.MESSAGE))).isEmpty();
    }

    @Test
    void onlyStringIdsAreSentAndNoRowMeansNone() {
        assertThat(context(true, JSON.readTree("""
                ["guard.violence",3,null,{"id":"x"}]""")).disabledRules(turn(Task.MESSAGE)))
                .isEqualTo(JSON.readTree("""
                        ["guard.violence"]"""));
        assertThat(context(true, null).disabledRules(turn(Task.MESSAGE))).isEmpty();
        when(settingsRepo.findById(USER)).thenReturn(Optional.empty());
        assertThat(new TurnContext(settingsRepo, JSON, toggles(true)).disabledRules(turn(Task.MESSAGE))).isEmpty();
    }

    // ------------------------------------------------------------------ prepare, generate, finalize requests

    private final HarnessTurnRepository turns = mock(HarnessTurnRepository.class);
    private final ChatRepository chats = mock(ChatRepository.class);
    private final MessageRepository messages = mock(MessageRepository.class);
    private final TurnStore store = mock(TurnStore.class);
    private final TurnContext ctx = mock(TurnContext.class);
    private final ProviderService providers = mock(ProviderService.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final TaskHandlers handlers = mock(TaskHandlers.class);

    private TurnRunner runner() {
        return new TurnRunner(turns, chats, messages, store, mock(TurnFinalizer.class), mock(TurnOutcomeService.class),
                new TurnRegistry(), ctx, mock(HistoryBuilder.class), providers, ai, mock(MessageMapper.class), JSON,
                props(), handlers, mock(PageLink.class), mock(com.learnai.service.PageService.class));
    }

    private void stubRun(HarnessTurn t) {
        when(turns.findById(t.getId())).thenReturn(Optional.of(t));
        when(providers.loadFresh(USER, t.getProviderId())).thenReturn(ModelProvider.builder().id(t.getProviderId())
                .userId(USER).kind(ProviderKind.HOST).model("llama3.2").build());
        when(ctx.user(any())).thenReturn(JSON.createObjectNode());
        when(ctx.provider(any())).thenReturn(JSON.createObjectNode());
        when(ctx.disabledRules(t)).thenReturn(OFF.deepCopy());
        when(store.fail(eq(t.getId()), anyString(), any(TurnStatus[].class))).thenReturn(true);
    }

    private static TurnRegistry.Handle handle() {
        TurnRegistry.Handle h = new TurnRegistry.Handle();
        h.writer = mock(SseWriter.class);
        when(h.writer.isOpen()).thenReturn(true);
        return h;
    }

    @Test
    void prepareAndGenerateCarryTheSwitchedOffRules() {
        HarnessTurn t = turn(Task.TITLE);
        stubRun(t);
        TaskHandler title = mock(TaskHandler.class);
        when(title.taskInput(any())).thenReturn(JSON.createObjectNode());
        when(handlers.get(Task.TITLE)).thenReturn(Optional.of(title));
        when(ai.prepare(any())).thenReturn(Flux.just(new AiEvent("prepared", JSON.readTree("""
                {"messages":[],"params":{},"outputSchema":null,"modelProfile":{},"clientGuard":{},"context":{}}"""))));
        when(store.transition(eq(t.getId()), eq(TurnStatus.GENERATING), any(TurnStatus[].class))).thenReturn(true);
        when(ai.generate(any())).thenReturn(Flux.error(new AiServiceException(HttpStatus.SERVICE_UNAVAILABLE,
                "MODEL_UNAVAILABLE", "stop here", true)));

        runner().run(t.getId(), handle());

        ArgumentCaptor<JsonNode> prepare = ArgumentCaptor.forClass(JsonNode.class);
        verify(ai).prepare(prepare.capture());
        assertThat(prepare.getValue().path("disabledRules")).isEqualTo(OFF);
        ArgumentCaptor<JsonNode> generate = ArgumentCaptor.forClass(JsonNode.class);
        verify(ai).generate(generate.capture());
        assertThat(generate.getValue().path("disabledRules")).isEqualTo(OFF);
    }

    @Test
    void aMessagePrepareCarriesTheSwitchedOffRules() {
        Chat chat = Chat.builder().id(UUID.randomUUID()).userId(USER).tab(Tab.CHAT).build();
        Message user = Message.builder().id(UUID.randomUUID()).chatId(chat.getId()).role(MessageRole.USER)
                .content("hi").build();
        HarnessTurn t = turn(Task.MESSAGE);
        t.setChatId(chat.getId());
        t.setUserMessageId(user.getId());
        stubRun(t);
        when(chats.findById(chat.getId())).thenReturn(Optional.of(chat));
        when(messages.findById(user.getId())).thenReturn(Optional.of(user));
        when(ai.prepare(any())).thenReturn(Flux.just(new AiEvent("error", JSON.readTree("""
                {"code":"INTERNAL_ERROR","message":"stop here","retryable":true}"""))));
        TurnRunner r = new TurnRunner(turns, chats, messages, store, mock(TurnFinalizer.class),
                mock(TurnOutcomeService.class), new TurnRegistry(), ctx, historyOf(), providers, ai,
                mock(MessageMapper.class), JSON, props(), handlers, mock(PageLink.class),
                mock(com.learnai.service.PageService.class));

        r.run(t.getId(), handle());

        ArgumentCaptor<JsonNode> prepare = ArgumentCaptor.forClass(JsonNode.class);
        verify(ai).prepare(prepare.capture());
        assertThat(prepare.getValue().path("disabledRules")).isEqualTo(OFF);
    }

    private static HistoryBuilder historyOf() {
        HistoryBuilder h = mock(HistoryBuilder.class);
        when(h.build(any(), any())).thenReturn(new HistoryBuilder.History(List.of(), null));
        return h;
    }

    @Test
    void finalizeCarriesTheRulesAndPassesOnWhatWasOff() {
        HarnessTurn t = turn(Task.MESSAGE);
        t.setStatus(TurnStatus.FINALIZING);
        t.setPrepareContext(JSON.createObjectNode());
        when(store.transition(eq(t.getId()), eq(TurnStatus.FINALIZING), any(TurnStatus.class))).thenReturn(true);
        when(turns.findById(t.getId())).thenReturn(Optional.of(t));
        when(ctx.user(any())).thenReturn(JSON.createObjectNode());
        when(ctx.disabledRules(t)).thenReturn(OFF.deepCopy());
        when(handlers.get(Task.MESSAGE)).thenReturn(Optional.empty());
        when(ai.finalizeTurn(any())).thenReturn(JSON.readTree("""
                {"status":"COMPLETED","content":"An answer.","rulesOff":["style.house"]}"""));
        TurnFinalizer finalizer = new TurnFinalizer(store, turns, mock(ModelProviderRepository.class), ai, ctx,
                mock(TurnOutcomeService.class), props(), JSON, handlers);

        finalizer.finalizeAndApply(t.getId(), TurnStatus.GENERATING, JSON.readTree("""
                {"content":"An answer.","finishReason":"STOP","stats":{}}"""), null);

        ArgumentCaptor<JsonNode> req = ArgumentCaptor.forClass(JsonNode.class);
        verify(ai).finalizeTurn(req.capture());
        assertThat(req.getValue().path("disabledRules")).isEqualTo(OFF);
        ArgumentCaptor<TurnStore.MessageResult> saved = ArgumentCaptor.forClass(TurnStore.MessageResult.class);
        verify(store).applyMessage(eq(t.getId()), any(), any(), saved.capture(), any());
        assertThat(saved.getValue().rulesOff()).isEqualTo(JSON.readTree("""
                ["style.house"]"""));
    }

    // ------------------------------------------------------------------ meta.rulesOff on the saved answer

    private Message savedAnswer(JsonNode prepareContext, JsonNode finalizeRulesOff) {
        Chat chat = Chat.builder().id(UUID.randomUUID()).userId(USER).tab(Tab.CHAT).build();
        Message question = Message.builder().id(UUID.randomUUID()).chatId(chat.getId()).role(MessageRole.USER)
                .content("q").meta(JSON.createObjectNode()).build();
        HarnessTurn t = turn(Task.MESSAGE);
        t.setChatId(chat.getId());
        t.setUserMessageId(question.getId());
        t.setStatus(TurnStatus.FINALIZING);
        t.setPrepareContext(prepareContext);
        HarnessTurnRepository turnRows = mock(HarnessTurnRepository.class);
        ChatRepository chatRows = mock(ChatRepository.class);
        MessageRepository rows = mock(MessageRepository.class);
        when(turnRows.findForUpdate(t.getId())).thenReturn(Optional.of(t));
        when(chatRows.findForUpdate(chat.getId())).thenReturn(Optional.of(chat));
        when(rows.findById(question.getId())).thenReturn(Optional.of(question));
        when(rows.saveAndFlush(any())).thenAnswer(i -> i.getArgument(0));
        when(rows.findByChatIdOrderByCreatedAtAsc(eq(chat.getId()), any(Limit.class))).thenReturn(List.of(question));

        new TurnStore(turnRows, chatRows, rows, mock(MessageMapper.class), JSON).applyMessage(t.getId(),
                List.of(TurnStatus.FINALIZING), TurnStatus.COMPLETED, new TurnStore.MessageResult("An answer.", null,
                        null, MessageStatus.COMPLETE, null, null, null, null, "STOP", finalizeRulesOff), null);

        ArgumentCaptor<Message> saved = ArgumentCaptor.forClass(Message.class);
        verify(rows, atLeastOnce()).saveAndFlush(saved.capture());
        return saved.getAllValues().stream().filter(m -> m.getRole() == MessageRole.ASSISTANT).findFirst()
                .orElseThrow();
    }

    @Test
    void theAnswerKeepsWhichRulesWereOff() {
        Message a = savedAnswer(JSON.readTree("""
                {"rulesOff":["guard.violence"]}"""), JSON.readTree("""
                ["style.house","style.house",5,"guard.violence"]"""));
        // finalize's list wins over prepare's; each id once, strings only
        assertThat(a.getMeta().path("rulesOff")).isEqualTo(JSON.readTree("""
                ["style.house","guard.violence"]"""));
    }

    @Test
    void aPrepareTimeAnswerUsesThePrepareContext() {
        Message a = savedAnswer(JSON.readTree("""
                {"rulesOff":["guard.violence"]}"""), null);
        assertThat(a.getMeta().path("rulesOff")).isEqualTo(JSON.readTree("""
                ["guard.violence"]"""));
    }

    @Test
    void withEveryRuleOnTheKeyIsAbsent() {
        assertThat(savedAnswer(JSON.readTree("""
                {"rulesOff":[]}"""), JSON.readTree("[]")).getMeta().has("rulesOff")).isFalse();
        assertThat(savedAnswer(JSON.createObjectNode(), null).getMeta().has("rulesOff")).isFalse();
        assertThat(savedAnswer(null, JSON.missingNode()).getMeta().has("rulesOff")).isFalse();
    }
}
