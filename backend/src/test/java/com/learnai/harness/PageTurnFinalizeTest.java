package com.learnai.harness;

import com.learnai.client.AiServiceClient;
import com.learnai.dto.response.TurnResult;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.enums.GenerationSide;
import com.learnai.entity.enums.ProviderKind;
import com.learnai.entity.enums.Task;
import com.learnai.entity.enums.TurnStatus;
import com.learnai.harness.task.TaskHandler;
import com.learnai.harness.task.TaskHandlers;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.repository.ModelProviderRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.props;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Page tasks at finalize (§6.4, §6.13): BLOCKED runs the task's terminal effects; `notice` reaches TurnResult. */
class PageTurnFinalizeTest {

    private final TurnStore store = mock(TurnStore.class);
    private final HarnessTurnRepository turns = mock(HarnessTurnRepository.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final TurnOutcomeService outcomes = mock(TurnOutcomeService.class);
    private final TaskHandlers handlers = mock(TaskHandlers.class);
    private final TaskHandler handler = mock(TaskHandler.class);
    private final TurnFinalizer finalizer = new TurnFinalizer(store, turns, mock(ModelProviderRepository.class), ai,
            mock(TurnContext.class), outcomes, props(), JSON, handlers);
    private HarnessTurn t;

    @BeforeEach
    void setUp() {
        t = HarnessTurn.builder().id(UUID.randomUUID()).userId(UUID.randomUUID()).providerId(UUID.randomUUID())
                .providerKind(ProviderKind.LOCAL_OLLAMA).model("llama3.2").task(Task.PAGE_SECTION)
                .generation(GenerationSide.CLIENT).status(TurnStatus.FINALIZING).request(JSON.createObjectNode())
                .expiresAt(Instant.now().plusSeconds(600)).build();
        when(turns.findById(t.getId())).thenReturn(Optional.of(t));
        when(store.transition(eq(t.getId()), any(TurnStatus.class), any(TurnStatus[].class))).thenReturn(true);
        when(handlers.get(Task.PAGE_SECTION)).thenReturn(Optional.of(handler));
        when(handler.taskInput(any())).thenReturn(JSON.createObjectNode());
    }

    private TurnResult run(String response) {
        when(ai.finalizeTurn(any())).thenReturn(JSON.readTree(response));
        JsonNode output = JSON.readTree("{\"content\":\"text\",\"finishReason\":\"STOP\",\"stats\":{}}");
        var o = finalizer.finalizeAndApply(t.getId(), TurnStatus.READY, output, null);
        return ((TurnFinalizer.Terminal) o).result();
    }

    @Test
    void aBlockedPageTurnRunsTheTerminalEffects() {
        TurnResult r = run("{\"status\":\"BLOCKED\",\"content\":\"I can't write that.\"}");
        assertThat(r.status()).isEqualTo(TurnStatus.BLOCKED);
        assertThat(r.notice()).isEqualTo("I can't write that.");
        verify(outcomes).taskEffects(t.getId());
        verify(store, never()).applyTask(any(), any(), any());
    }

    @Test
    void aCompletedPageTurnRelaysTheNotice() {
        when(store.applyTask(eq(t.getId()), eq(handler), any())).thenReturn(Optional.of("data"));
        TurnResult r = run("{\"status\":\"COMPLETED\",\"data\":{},\"notice\":\"A safety note.\"}");
        assertThat(r.status()).isEqualTo(TurnStatus.COMPLETED);
        assertThat(r.data()).isEqualTo("data");
        assertThat(r.notice()).isEqualTo("A safety note.");

        assertThat(run("{\"status\":\"COMPLETED\",\"data\":{},\"notice\":null}").notice()).isNull();
        assertThat(run("{\"status\":\"COMPLETED\",\"data\":{}}").notice()).isNull();
    }

    @Test
    void otherTasksNeverCarryANotice() {
        t.setTask(Task.LEARN_PLAN);
        when(handlers.get(Task.LEARN_PLAN)).thenReturn(Optional.of(handler));
        when(store.applyTask(eq(t.getId()), eq(handler), any())).thenReturn(Optional.of("data"));
        assertThat(run("{\"status\":\"COMPLETED\",\"data\":{},\"notice\":\"x\"}").notice()).isNull();
    }

    /** A MESSAGE turn out of attempts: the AI service's reason (already in the output language) replaces the fixed text. */
    @Test
    void aFailedMessageTurnUsesTheAiServicesNotice() {
        t.setTask(Task.MESSAGE);
        when(store.fail(eq(t.getId()), any(), eq(TurnStatus.FINALIZING))).thenReturn(true);
        TurnResult r = run("""
                {"status":"EMPTY","attemptsLeft":0,"notice":"The model answered in the wrong language. Try again or pick another model."}""");
        assertThat(r.status()).isEqualTo(TurnStatus.FAILED);
        assertThat(r.notice()).isEqualTo("The model answered in the wrong language. Try again or pick another model.");
        assertThat(run("{\"status\":\"SCHEMA_INVALID\",\"attemptsLeft\":0,\"notice\":\" \"}").notice())
                .isEqualTo(TurnFinalizer.FAILED_NOTICE);
        assertThat(run("{\"status\":\"EMPTY\",\"attemptsLeft\":0}").notice()).isEqualTo(TurnFinalizer.FAILED_NOTICE);
    }
}
