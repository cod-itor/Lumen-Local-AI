package com.learnai.harness;

import com.learnai.client.AiEvent;
import com.learnai.client.AiServiceClient;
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

/** Model switch: a turn on a second installed host model runs that model, and "Loading <model>…" reaches the browser. */
class HostModelTurnTest {

    private static final UUID USER = UUID.randomUUID();

    private final HarnessTurnRepository turns = mock(HarnessTurnRepository.class);
    private final TurnStore store = mock(TurnStore.class);
    private final TurnContext ctx = mock(TurnContext.class);
    private final ProviderService providers = mock(ProviderService.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final TaskHandlers handlers = mock(TaskHandlers.class);

    @Test
    void aTurnOnTheSecondModelGeneratesWithItAndRelaysTheLoadingStatus() {
        ModelProvider qwen = ModelProvider.builder().id(UUID.randomUUID()).userId(USER).kind(ProviderKind.HOST)
                .model("qwen3.5:9b").build();
        HarnessTurn t = HarnessTurn.builder().id(UUID.randomUUID()).userId(USER).providerId(qwen.getId())
                .providerKind(ProviderKind.HOST).model("qwen3.5:9b").task(Task.TITLE)
                .generation(GenerationSide.SERVER).status(TurnStatus.PREPARING).request(JSON.createObjectNode())
                .expiresAt(Instant.now().plusSeconds(600)).build();
        when(turns.findById(t.getId())).thenReturn(Optional.of(t));
        when(providers.loadFresh(USER, qwen.getId())).thenReturn(qwen);
        when(ctx.user(any())).thenReturn(JSON.createObjectNode());
        when(ctx.provider(any())).thenReturn(JSON.createObjectNode());
        when(ctx.disabledRules(t)).thenReturn(JSON.createArrayNode());
        when(store.fail(eq(t.getId()), anyString(), any(TurnStatus[].class))).thenReturn(true);
        when(store.transition(eq(t.getId()), eq(TurnStatus.GENERATING), any(TurnStatus[].class))).thenReturn(true);
        TaskHandler title = mock(TaskHandler.class);
        when(title.taskInput(any())).thenReturn(JSON.createObjectNode());
        when(handlers.get(Task.TITLE)).thenReturn(Optional.of(title));
        when(ai.prepare(any())).thenReturn(Flux.just(new AiEvent("prepared", JSON.readTree("""
                {"messages":[],"params":{},"outputSchema":null,"modelProfile":{},"clientGuard":{},"context":{}}"""))));
        when(ai.generate(any())).thenReturn(Flux.just(
                new AiEvent("status", JSON.readTree("""
                        {"stage":"LOADING_MODEL","detail":"qwen3.5:9b"}""")),
                new AiEvent("error", JSON.readTree("""
                        {"code":"MODEL_UNAVAILABLE","message":"stop","retryable":true}"""))));
        TurnRegistry.Handle h = new TurnRegistry.Handle();
        h.writer = mock(SseWriter.class);
        when(h.writer.isOpen()).thenReturn(true);

        new TurnRunner(turns, mock(ChatRepository.class), mock(MessageRepository.class), store,
                mock(TurnFinalizer.class), mock(TurnOutcomeService.class), new TurnRegistry(), ctx,
                mock(HistoryBuilder.class), providers, ai, mock(MessageMapper.class), JSON, props(), handlers,
                mock(PageLink.class), mock(com.learnai.service.PageService.class)).run(t.getId(), h);

        ArgumentCaptor<JsonNode> generate = ArgumentCaptor.forClass(JsonNode.class);
        verify(ai).generate(generate.capture());
        assertThat(generate.getValue().path("target").path("kind").asString()).isEqualTo("HOST");
        assertThat(generate.getValue().path("target").path("model").asString()).isEqualTo("qwen3.5:9b");
        ArgumentCaptor<Object> status = ArgumentCaptor.forClass(Object.class);
        verify(h.writer, org.mockito.Mockito.atLeastOnce()).send(eq("status"), status.capture());
        JsonNode loading = JSON.readTree("""
                {"stage":"LOADING_MODEL","detail":"qwen3.5:9b"}""");
        assertThat(status.getAllValues().stream().map(s -> (JsonNode) JSON.valueToTree(s))).contains(loading);
    }
}
