package com.learnai.service.impl;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.dto.response.EvalDtos.EvalCaseDto;
import com.learnai.dto.response.EvalDtos.EvalModelRankDto;
import com.learnai.entity.EvalRun;
import com.learnai.entity.enums.EvalMode;
import com.learnai.entity.enums.EvalRunStatus;
import com.learnai.entity.enums.ProviderKind;
import com.learnai.exception.ApiException;
import com.learnai.harness.TurnOutcomeService;
import com.learnai.harness.TurnRegistry;
import com.learnai.harness.TurnStore;
import com.learnai.repository.EvalResultRepository;
import com.learnai.repository.EvalRunRepository;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.service.ProviderService;
import com.learnai.service.eval.EvalMapper;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Feature 12: the cases of a suite, run versions, and "Your models". */
class EvalModelsTest {

    private static final EvalMapper MAPPER = new EvalMapper(JSON);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final EvalRunRepository runs = mock(EvalRunRepository.class);
    private final EvalServiceImpl service = new EvalServiceImpl(runs, mock(EvalResultRepository.class),
            mock(ProviderService.class), new AiFeatures(ai), mock(HarnessTurnRepository.class), mock(TurnStore.class),
            mock(TurnOutcomeService.class), mock(TurnRegistry.class), ai, MAPPER, JSON, mock(TransactionTemplate.class));

    private static EvalRun run(UUID provider, String model, EvalMode mode, EvalRunStatus status, Float score,
                               int suiteVersion, String rules, String day) {
        return EvalRun.builder().id(UUID.randomUUID()).providerId(provider).providerKind(ProviderKind.LOCAL_OLLAMA)
                .model(model).suite("core").suiteVersion(suiteVersion).mode(mode).status(status).score(score)
                .rulesVersion(rules).caseIds(JSON.readTree("[]")).categoryScores(JSON.readTree("{}"))
                .speed(JSON.readTree("{}")).createdAt(Instant.parse(day + "T00:00:00Z")).build();
    }

    @Test
    void bestFullRunPerModelRankedWithinOneSuiteVersion() {
        UUID llama = UUID.randomUUID();
        UUID qwen = UUID.randomUUID();
        List<EvalRun> all = List.of(
                run(llama, "llama3.2", EvalMode.FULL, EvalRunStatus.COMPLETED, 0.90f, 3, "rules-a", "2026-11-01"),
                run(llama, "llama3.2", EvalMode.FULL, EvalRunStatus.COMPLETED, 0.95f, 3, "rules-b", "2026-11-02"),
                run(llama, "llama3.2", EvalMode.QUICK, EvalRunStatus.COMPLETED, 1.0f, 3, "rules-b", "2026-11-03"),
                run(qwen, "qwen3.5:9b", EvalMode.FULL, EvalRunStatus.COMPLETED, 0.97f, 3, "rules-b", "2026-11-04"),
                run(qwen, "qwen3.5:9b", EvalMode.FULL, EvalRunStatus.FAILED, 0.99f, 3, "rules-b", "2026-11-05"),
                run(null, "gemma", EvalMode.FULL, EvalRunStatus.COMPLETED, 0.99f, 2, "rules-old", "2026-10-01"));
        List<EvalModelRankDto> r = EvalServiceImpl.rank(all, MAPPER);
        assertThat(r).extracting(EvalModelRankDto::model, EvalModelRankDto::rank, EvalModelRankDto::suiteVersion)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("qwen3.5:9b", 1, 3),
                        org.assertj.core.groups.Tuple.tuple("llama3.2", 2, 3),
                        org.assertj.core.groups.Tuple.tuple("gemma", 1, 2)); // an older suite version: its own table
        EvalModelRankDto llamaRow = r.get(1);
        assertThat(llamaRow.best().score()).isEqualTo(0.95, org.assertj.core.data.Offset.offset(1e-6));
        assertThat(llamaRow.runs()).isEqualTo(2); // the Quick run is not counted
        assertThat(llamaRow.rulesVersions()).containsExactly("rules-a", "rules-b");
        assertThat(llamaRow.best().rulesVersion()).isEqualTo("rules-b");
        assertThat(llamaRow.best().suiteVersion()).isEqualTo(3);
        assertThat(r.get(2).providerId()).isNull(); // deleted provider: no "Make default"
        assertThat(EvalServiceImpl.rank(List.of(), MAPPER)).isEmpty();
    }

    @Test
    void casesCarryTheQuestionWhenTheAiServiceSendsIt() {
        when(ai.suite("core")).thenReturn(JSON.readTree("""
                {"id":"core","version":3,"cases":[
                 {"id":"rag-late-fee","category":"GROUNDING","quick":true,"task":"MESSAGE",
                  "input":"What is the late fee?","expect":"Cites the fee and the source."},
                 {"id":"json-quiz","category":"JSON","quick":false,"task":"QUIZ"}]}"""));
        assertThat(service.cases("core")).containsExactly(
                new EvalCaseDto("rag-late-fee", "GROUNDING", true, "MESSAGE", "What is the late fee?",
                        "Cites the fee and the source."),
                new EvalCaseDto("json-quiz", "JSON", false, "QUIZ", null, null));
        when(ai.suite("nope")).thenThrow(new AiServiceException(HttpStatus.BAD_GATEWAY, "NOT_FOUND", "x", false));
        assertThatThrownBy(() -> service.cases("nope")).isInstanceOfSatisfying(ApiException.class,
                e -> assertThat(e.getStatus()).isEqualTo(HttpStatus.NOT_FOUND));
    }
}
