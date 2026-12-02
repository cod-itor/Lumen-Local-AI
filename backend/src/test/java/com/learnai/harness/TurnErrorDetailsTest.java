package com.learnai.harness;

import com.learnai.client.AiEvent;
import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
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
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import reactor.core.publisher.Flux;
import tools.jackson.databind.JsonNode;

import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.props;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * An AI `error` reaches the client's turn stream with `details.feature` and `.reason` only (the client picks its
 * EN/KM text from them).
 */
class TurnErrorDetailsTest {

    private static final UUID USER = UUID.randomUUID();

    private final HarnessTurnRepository turns = mock(HarnessTurnRepository.class);
    private final TurnStore store = mock(TurnStore.class);
    private final TurnContext ctx = mock(TurnContext.class);
    private final ProviderService providers = mock(ProviderService.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final TaskHandlers handlers = mock(TaskHandlers.class);
    private final AppProperties props = props();
    private final TurnRunner runner = new TurnRunner(turns, mock(ChatRepository.class), mock(MessageRepository.class),
            store, mock(TurnFinalizer.class), mock(TurnOutcomeService.class), new TurnRegistry(), ctx,
            mock(HistoryBuilder.class), providers, ai, mock(MessageMapper.class), JSON, props, handlers,
            mock(PageLink.class), mock(com.learnai.service.PageService.class));
    private final HarnessTurn turn = HarnessTurn.builder().id(UUID.randomUUID()).userId(USER)
            .providerId(UUID.randomUUID()).task(Task.TITLE).generation(GenerationSide.SERVER)
            .status(TurnStatus.PREPARING).expiresAt(Instant.now().plusSeconds(600)).build();
    private final SseWriter writer = mock(SseWriter.class);

    @BeforeEach
    void setUp() {
        when(turns.findById(turn.getId())).thenReturn(Optional.of(turn));
        when(providers.loadFresh(USER, turn.getProviderId())).thenReturn(ModelProvider.builder()
                .id(turn.getProviderId()).userId(USER).kind(ProviderKind.HOST).model("llama3.2").build());
        when(ctx.user(any())).thenReturn(JSON.createObjectNode());
        when(ctx.provider(any())).thenReturn(JSON.createObjectNode());
        TaskHandler title = mock(TaskHandler.class);
        when(title.taskInput(any())).thenReturn(JSON.createObjectNode());
        when(handlers.get(Task.TITLE)).thenReturn(Optional.of(title));
        when(store.fail(eq(turn.getId()), anyString(), any(TurnStatus[].class))).thenReturn(true);
    }

    private JsonNode errorEvent() {
        TurnRegistry.Handle h = new TurnRegistry.Handle();
        h.writer = writer;
        runner.run(turn.getId(), h);
        ArgumentCaptor<Object> data = ArgumentCaptor.forClass(Object.class);
        verify(writer).finish(eq("error"), data.capture());
        return JSON.valueToTree(data.getValue());
    }

    @Test
    void anErrorEventFromTheStreamKeepsItsFeatureAndAMissingReasonIsNotInstalled() {
        when(ai.prepare(any())).thenReturn(Flux.just(new AiEvent("error", JSON.readTree("""
                {"code":"FEATURE_UNAVAILABLE","message":"Web search is not installed on this computer.",
                 "retryable":false,"details":{"feature":"webSearch"}}"""))));

        assertThat(errorEvent()).isEqualTo(JSON.readTree("""
                {"code":"FEATURE_UNAVAILABLE","message":"Web search is not installed on this computer.",
                 "retryable":false,"details":{"feature":"webSearch","reason":"notInstalled"}}"""));
        verify(store).fail(eq(turn.getId()), eq("FEATURE_UNAVAILABLE"), any(TurnStatus[].class));
    }

    @Test
    void aRefusalOfTheAnswerBeforeItsStreamKeepsCodeMessageRetryableAndDetails() {
        // Ollama stopped: /generate answers a JSON 503 instead of a stream (mapped by AiServiceClient.map).
        when(ai.prepare(any())).thenReturn(Flux.just(new AiEvent("prepared", JSON.readTree("""
                {"messages":[],"params":{},"outputSchema":null,"modelProfile":{},"clientGuard":{}}"""))));
        when(store.transition(eq(turn.getId()), eq(TurnStatus.GENERATING), any(TurnStatus[].class))).thenReturn(true);
        when(ai.generate(any())).thenReturn(Flux.error(new AiServiceException(HttpStatus.SERVICE_UNAVAILABLE,
                "FEATURE_UNAVAILABLE", "Chat with the built-in model cannot be used right now.", true,
                Map.of("feature", "hostChat", "reason", "notRunning"))));
        TurnRegistry.Handle h = new TurnRegistry.Handle();
        h.writer = writer;
        when(writer.isOpen()).thenReturn(true);

        runner.run(turn.getId(), h);

        ArgumentCaptor<Object> data = ArgumentCaptor.forClass(Object.class);
        verify(writer).finish(eq("error"), data.capture());
        JsonNode sent = JSON.valueToTree(data.getValue());
        assertThat(sent).isEqualTo(JSON.readTree("""
                {"code":"FEATURE_UNAVAILABLE","message":"Chat with the built-in model cannot be used right now.",
                 "retryable":true,"details":{"feature":"hostChat","reason":"notRunning"}}"""));
        verify(store).fail(eq(turn.getId()), eq("FEATURE_UNAVAILABLE"), any(TurnStatus[].class));
    }

    @Test
    void aRefusalBeforeTheStreamKeepsItsFeature() {
        when(ai.prepare(any())).thenReturn(Flux.error(new AiServiceException(HttpStatus.SERVICE_UNAVAILABLE,
                "FEATURE_UNAVAILABLE", "The built-in chat model is not installed.", false,
                Map.of("feature", "hostChat", "reason", "notInstalled")))); // as AiServiceClient.map builds it

        assertThat(errorEvent()).isEqualTo(JSON.readTree("""
                {"code":"FEATURE_UNAVAILABLE","message":"The built-in chat model is not installed.",
                 "retryable":false,"details":{"feature":"hostChat","reason":"notInstalled"}}"""));
    }

    @Test
    void onlyTheFeatureAndTheReasonAreRelayed() {
        when(ai.prepare(any())).thenReturn(Flux.just(new AiEvent("error", JSON.readTree("""
                {"code":"FEATURE_UNAVAILABLE","message":"Web search cannot be used right now.","retryable":true,
                 "details":{"feature":"webSearch","reason":"notRunning","searxng":"http://localhost:8888"}}"""))));

        assertThat(errorEvent()).isEqualTo(JSON.readTree("""
                {"code":"FEATURE_UNAVAILABLE","message":"Web search cannot be used right now.","retryable":true,
                 "details":{"feature":"webSearch","reason":"notRunning"}}"""));
    }

    @Test
    void anErrorWithoutDetailsKeepsItsShape() {
        when(ai.prepare(any())).thenReturn(Flux.just(new AiEvent("error", JSON.readTree("""
                {"code":"INTERNAL_ERROR","message":"AI service error.","retryable":true}"""))));

        assertThat(errorEvent()).isEqualTo(JSON.readTree("""
                {"code":"INTERNAL_ERROR","message":"AI service error.","retryable":true}"""));
    }
}
