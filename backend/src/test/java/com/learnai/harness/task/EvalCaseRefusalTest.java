package com.learnai.harness.task;

import com.learnai.client.AiServiceClient;
import com.learnai.dto.request.HarnessTurnRequest;
import com.learnai.entity.EvalResult;
import com.learnai.entity.EvalRun;
import com.learnai.entity.enums.EvalMode;
import com.learnai.entity.enums.EvalRunStatus;
import com.learnai.entity.enums.Task;
import com.learnai.repository.EvalResultRepository;
import com.learnai.repository.EvalRunRepository;
import com.learnai.repository.ModelProviderRepository;
import com.learnai.service.eval.EvalMapper;
import com.learnai.service.eval.EvalScoring;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.node.ArrayNode;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * A Model Test case refused with 503 (the run's HOST provider went away mid-run) creates no turn; it is stored as an
 * error result, so the run fails after the error limit instead of staying RUNNING.
 */
class EvalCaseRefusalTest {

    private static final UUID USER = UUID.randomUUID();
    private static final UUID PROVIDER = UUID.randomUUID();

    private final EvalRunRepository runs = mock(EvalRunRepository.class);
    private final EvalResultRepository results = mock(EvalResultRepository.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final EvalCaseTaskHandler handler = new EvalCaseTaskHandler(runs, results,
            new EvalScoring(runs, results, mock(ModelProviderRepository.class), ai, JSON), mock(EvalMapper.class), JSON);
    private final List<EvalResult> stored = new ArrayList<>();
    private EvalRun run;

    @BeforeEach
    void setUp() {
        ArrayNode ids = JSON.createArrayNode();
        for (int i = 1; i <= 8; i++) ids.add("case-" + i);
        run = EvalRun.builder().id(UUID.randomUUID()).userId(USER).providerId(PROVIDER).suite("core")
                .mode(EvalMode.QUICK).status(EvalRunStatus.RUNNING).caseIds(ids)
                .caseCategories(JSON.createObjectNode()).build();
        when(runs.findByIdAndUserId(run.getId(), USER)).thenAnswer(i -> Optional.of(run));
        when(runs.findForUpdate(run.getId())).thenAnswer(i -> Optional.of(run));
        when(runs.findSuite(run.getId(), USER)).thenAnswer(i -> Optional.of(run.getSuite()));
        when(results.findByRunIdAndCaseId(eq(run.getId()), anyString())).thenAnswer(i -> stored.stream()
                .filter(r -> r.getCaseId().equals(i.getArgument(1))).findFirst());
        when(results.findByRunIdOrderByCreatedAtAsc(run.getId())).thenAnswer(i -> List.copyOf(stored));
        when(results.saveAndFlush(any())).thenAnswer(i -> {
            EvalResult r = i.getArgument(0);
            if (r.getId() == null) {
                r.setId(UUID.randomUUID());
                stored.add(r);
            }
            return r;
        });
        when(ai.suite("core")).thenReturn(JSON.readTree("{\"maxErrorResults\":5,\"weights\":{}}"));
    }

    private HarnessTurnRequest evalCase(String caseId) {
        return new HarnessTurnRequest(Task.EVAL_CASE, PROVIDER, null, null, null, null, null, null, null, null,
                new HarnessTurnRequest.Target("EVAL_RUN", run.getId()), Map.of("caseId", caseId));
    }

    @Test
    void aRefusedCaseIsStoredAsAnErrorResult() {
        handler.onRefused(USER, evalCase("case-1"), "FEATURE_UNAVAILABLE");

        assertThat(stored).singleElement().satisfies(r -> {
            assertThat(r.getCaseId()).isEqualTo("case-1");
            assertThat(r.isPassed()).isFalse();
            assertThat(r.getError()).isEqualTo("FEATURE_UNAVAILABLE");
        });
        assertThat(run.getCompletedCases()).isEqualTo(1);
        assertThat(run.getStatus()).isEqualTo(EvalRunStatus.RUNNING);
    }

    @Test
    void theSameCaseRefusedAgainReplacesItsErrorResult() {
        handler.onRefused(USER, evalCase("case-1"), "FEATURE_UNAVAILABLE");
        handler.onRefused(USER, evalCase("case-1"), "FEATURE_UNAVAILABLE");

        assertThat(stored).hasSize(1);
        assertThat(run.getStatus()).isEqualTo(EvalRunStatus.RUNNING);
    }

    @Test
    void fiveRefusedCasesFailTheRun() {
        for (int i = 1; i <= 4; i++) handler.onRefused(USER, evalCase("case-" + i), "FEATURE_UNAVAILABLE");
        assertThat(run.getStatus()).isEqualTo(EvalRunStatus.RUNNING);

        handler.onRefused(USER, evalCase("case-5"), "FEATURE_UNAVAILABLE");

        assertThat(run.getStatus()).isEqualTo(EvalRunStatus.FAILED);
        assertThat(run.getFinishedAt()).isNotNull();
    }

    @Test
    void theSuiteIsReadFromTheAiServiceBeforeTheRunIsLoadedOrLocked() {
        // ai.suite can take 10 s; other cases and Stop wait for the run row while it is locked.
        org.mockito.InOrder order = org.mockito.Mockito.inOrder(ai, runs);

        handler.onRefused(USER, evalCase("case-1"), "FEATURE_UNAVAILABLE");

        order.verify(ai).suite("core");
        order.verify(runs).findByIdAndUserId(run.getId(), USER);
        order.verify(runs).findForUpdate(run.getId());
        order.verify(ai, never()).suite(anyString());
    }

    @Test
    void aRefusalForARunThatIsGoneStoresNothing() {
        when(runs.findSuite(run.getId(), USER)).thenReturn(Optional.empty());

        handler.onRefused(USER, evalCase("case-1"), "FEATURE_UNAVAILABLE");

        verify(runs, never()).findForUpdate(any());
        verify(ai, never()).suite(anyString());
        assertThat(stored).isEmpty();
    }

    @Test
    void aRequestThatIsNotACaseOfTheRunningRunStoresNothing() {
        handler.onRefused(USER, evalCase("not-in-the-run"), "FEATURE_UNAVAILABLE");
        run.setStatus(EvalRunStatus.CANCELLED);
        handler.onRefused(USER, evalCase("case-1"), "FEATURE_UNAVAILABLE");

        assertThat(stored).isEmpty();
        verify(results, never()).saveAndFlush(any());
    }
}
