package com.learnai.service.impl;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.dto.request.HarnessTurnRequest;
import com.learnai.entity.Chat;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.UserSettings;
import com.learnai.entity.enums.OutputLanguage;
import com.learnai.entity.enums.ProviderKind;
import com.learnai.entity.enums.Tab;
import com.learnai.entity.enums.Task;
import com.learnai.harness.TurnContext;
import com.learnai.harness.TurnFinalizer;
import com.learnai.harness.TurnOutcomeService;
import com.learnai.harness.TurnRegistry;
import com.learnai.harness.TurnRunner;
import com.learnai.harness.TurnStore;
import com.learnai.harness.task.TaskHandler;
import com.learnai.harness.task.TaskHandlers;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.repository.ModelProviderRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ScheduledExecutorService;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.answers;
import static com.learnai.FeatureTestSupport.assertUnavailable;
import static com.learnai.FeatureTestSupport.caps;
import static com.learnai.FeatureTestSupport.noTx;
import static com.learnai.FeatureTestSupport.props;
import static com.learnai.FeatureTestSupport.withReasons;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/** POST /api/harness/turns: a turn that needs a feature that is off is refused before the user message is saved. */
class TurnFeatureGateTest {

    private static final UUID USER = UUID.randomUUID();
    private static final String ALL_ON = """
            {"hostChat":true,"documents":true,"webSearch":true,"translation":true}""";

    private final ModelProviderRepository providers = mock(ModelProviderRepository.class);
    private final ChatRepository chats = mock(ChatRepository.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final TurnStore store = mock(TurnStore.class);
    private final TurnContext ctx = mock(TurnContext.class);
    private final TurnOutcomeService outcomes = mock(TurnOutcomeService.class);
    private final TaskHandlers handlers = mock(TaskHandlers.class);
    private final HarnessServiceImpl service = new HarnessServiceImpl(
            new ProviderServiceImpl(providers, ai, new AiFeatures(ai), JSON, noTx()), chats, new AiFeatures(ai),
            mock(HarnessTurnRepository.class), store, mock(TurnRunner.class), mock(TurnFinalizer.class),
            mock(TurnRegistry.class), outcomes, ctx, props(), JSON,
            mock(ExecutorService.class), mock(ScheduledExecutorService.class), handlers,
            mock(com.learnai.repository.PageDocRepository.class));

    private final ModelProvider host = provider(ProviderKind.HOST, "llama3.2");
    private final ModelProvider browser = provider(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC");
    private final Chat chatTab = chat(Tab.CHAT);
    private final Chat docsTab = chat(Tab.DOCS);

    private static ModelProvider provider(ProviderKind kind, String model) {
        return ModelProvider.builder().id(UUID.randomUUID()).userId(USER).kind(kind).name("p").model(model)
                .modelProfile(JSON.createObjectNode().put("khmerNative", false))
                .profileOverrides(JSON.createObjectNode()).defaultProvider(false).build();
    }

    private static Chat chat(Tab tab) {
        return Chat.builder().id(UUID.randomUUID()).userId(USER).tab(tab).build();
    }

    @BeforeEach
    void setUp() {
        for (ModelProvider p : new ModelProvider[] {host, browser}) {
            when(providers.findByIdAndUserId(p.getId(), USER)).thenReturn(Optional.of(p));
        }
        for (Chat c : new Chat[] {chatTab, docsTab}) when(chats.findByIdAndUserId(c.getId(), USER)).thenReturn(Optional.of(c));
        when(ctx.settings(USER)).thenReturn(UserSettings.builder().build());
        // Reaching the store means the turn passed every feature check (the store saves the user message).
        when(store.createMessageTurn(eq(USER), any(), any(), any(), anyString()))
                .thenThrow(new IllegalStateException("store reached"));
    }

    private static HarnessTurnRequest message(ModelProvider p, Chat c, Boolean webSearch, OutputLanguage lang) {
        return new HarnessTurnRequest(Task.MESSAGE, p.getId(), c.getId(), "What is photosynthesis?", null, null,
                null, null, webSearch, lang, null, null);
    }

    private Throwable start(HarnessTurnRequest r) {
        return catchThrowable(() -> service.startTurn(USER, r));
    }

    @Test
    void hostTurnRefusedWhileHostChatIsOff() {
        answers(ai, caps("""
                {"hostChat":false,"documents":true}"""));
        assertUnavailable(start(message(host, chatTab, false, null)), "hostChat", AiFeatures.Feature.HOST_CHAT.message);
        verifyNoInteractions(store);
    }

    @Test
    void hostTaskTurnRefusedWhileHostChatIsOff() {
        TaskHandler title = mock(TaskHandler.class);
        when(handlers.get(Task.TITLE)).thenReturn(Optional.of(title));
        answers(ai, caps("""
                {"hostChat":false,"documents":true}"""));
        HarnessTurnRequest r = new HarnessTurnRequest(Task.TITLE, host.getId(), null, null, null, null, null, null,
                null, null, new HarnessTurnRequest.Target("CHAT", chatTab.getId()), null);

        assertUnavailable(start(r), "hostChat", AiFeatures.Feature.HOST_CHAT.message);
        verifyNoInteractions(store);
        verify(title, never()).target(any(), any());
        // no turn exists, so the task records the refusal itself (a Model Test case stores an error result)
        verify(outcomes).onRefused(title, USER, r, "FEATURE_UNAVAILABLE");
    }

    @Test
    void aRefusedMessageTurnHasNoTaskToTell() {
        answers(ai, caps("""
                {"hostChat":false}"""));
        assertUnavailable(start(message(host, chatTab, false, null)), "hostChat", AiFeatures.Feature.HOST_CHAT.message);
        verify(outcomes, never()).onRefused(any(), any(), any(), any());
    }

    @Test
    void docsTurnRefusedWhileDocumentsAreOff() {
        answers(ai, caps("""
                {"hostChat":true,"documents":false}""", "llama3.2"));
        assertUnavailable(start(message(browser, docsTab, false, null)), "documents",
                "Documents are not installed on this computer. Run ./setup.sh and tick Documents.");
        verifyNoInteractions(store);
    }

    @Test
    void webSearchTurnRefusedWhileWebSearchIsNotInstalled() {
        answers(ai, caps("""
                {"hostChat":true,"documents":true,"webSearch":false}""", "llama3.2"));
        assertUnavailable(start(message(browser, chatTab, true, null)), "webSearch",
                "Web search is not installed on this computer. Run ./setup.sh and tick Web search.");
        verifyNoInteractions(store);
    }

    @Test
    void webSearchTurnGoesOnWhileTheSearchServiceIsNotRunning() {
        // Web search is on by default: the AI service answers as chat with a note (webOutcome UNAVAILABLE).
        answers(ai, withReasons(caps("""
                {"hostChat":true,"documents":true,"webSearch":false}""", "llama3.2"), """
                {"webSearch":"notRunning"}"""));
        assertThat(start(message(browser, chatTab, true, null))).hasMessage("store reached");
        assertThat(start(message(host, chatTab, true, null))).hasMessage("store reached");
    }

    @Test
    void khmerAnswerIsNotRefusedWhileTranslationIsOff() {
        // The AI service answers in English with a notice; only it sees Khmer asked for in the text.
        answers(ai, caps("""
                {"hostChat":true,"documents":true,"translation":false}""", "llama3.2"));
        assertThat(start(message(browser, chatTab, false, OutputLanguage.KM))).hasMessage("store reached");
        assertThat(start(message(host, chatTab, false, OutputLanguage.BOTH))).hasMessage("store reached");
        when(ctx.settings(USER)).thenReturn(UserSettings.builder().outputLanguage(OutputLanguage.KM).build());
        assertThat(start(message(browser, chatTab, false, null))).hasMessage("store reached");
    }

    @Test
    void featuresThatAreOnPassEveryCheck() {
        answers(ai, caps(ALL_ON, "llama3.2"));
        assertThat(start(message(host, chatTab, true, OutputLanguage.KM))).hasMessage("store reached");
        assertThat(start(message(browser, docsTab, false, OutputLanguage.BOTH))).hasMessage("store reached");
    }

    @Test
    void featuresThatAreNotNeededAreNotChecked() {
        answers(ai, caps("""
                {"hostChat":false,"documents":false,"webSearch":false,"translation":false}"""));
        // CHAT tab without web search, English answer; DOCS-only and search-only flags do not matter.
        assertThat(start(message(browser, chatTab, false, OutputLanguage.EN))).hasMessage("store reached");
        // web search asked in a DOCS chat is ignored (API_CONTRACT §6.4 rule 3), so only Documents counts there
        answers(ai, caps("""
                {"documents":true,"webSearch":false,"translation":false}"""));
        assertThat(start(message(browser, docsTab, true, OutputLanguage.EN))).hasMessage("store reached");
    }

    @Test
    void nothingIsRefusedWhileTheAiServiceIsDown() {
        when(ai.capabilities()).thenThrow(AiServiceException.unavailable());
        assertThat(start(message(host, docsTab, true, OutputLanguage.KM))).hasMessage("store reached");
    }
}
