package com.learnai.service.impl;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.dto.request.CreateEvalRunRequest;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.enums.EvalMode;
import com.learnai.entity.enums.ProviderKind;
import com.learnai.harness.TurnOutcomeService;
import com.learnai.harness.TurnRegistry;
import com.learnai.harness.TurnStore;
import com.learnai.repository.EvalResultRepository;
import com.learnai.repository.EvalRunRepository;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.repository.ModelProviderRepository;
import com.learnai.service.ProviderService;
import com.learnai.service.eval.EvalMapper;
import org.junit.jupiter.api.Test;

import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.answers;
import static com.learnai.FeatureTestSupport.assertUnavailable;
import static com.learnai.FeatureTestSupport.caps;
import static com.learnai.FeatureTestSupport.noTx;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/** POST /api/evals/runs: the core suite asks document questions, so a run needs Documents. */
class EvalRunFeatureTest {

    private static final UUID USER = UUID.randomUUID();

    private final EvalRunRepository runs = mock(EvalRunRepository.class);
    private final ProviderService providers = mock(ProviderService.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final EvalServiceImpl service = new EvalServiceImpl(runs, mock(EvalResultRepository.class), providers,
            new AiFeatures(ai), mock(HarnessTurnRepository.class), mock(TurnStore.class),
            mock(TurnOutcomeService.class), mock(TurnRegistry.class), ai, mock(EvalMapper.class), JSON, noTx());

    @Test
    void refusedWhileDocumentsAreOff() {
        ModelProvider p = ModelProvider.builder().id(UUID.randomUUID()).userId(USER).kind(ProviderKind.BROWSER)
                .model("Qwen3.5-2B-q4f16_1-MLC").build();
        when(providers.forTurn(USER, p.getId())).thenReturn(p);
        answers(ai, caps("""
                {"documents":false}"""));

        assertUnavailable(catchThrowable(() -> service.create(USER, new CreateEvalRunRequest(p.getId(), "core",
                        EvalMode.QUICK))), "documents",
                "Model Test needs Documents for its document questions. Documents are not installed on this "
                        + "computer. Run ./setup.sh and tick Documents.");
        verifyNoInteractions(runs);
        verify(ai, never()).suite("core");
    }

    @Test
    void refusedWithTheNotRunningTextWhileOllamaIsStopped() {
        ModelProvider p = ModelProvider.builder().id(UUID.randomUUID()).userId(USER).kind(ProviderKind.BROWSER)
                .model("Qwen3.5-2B-q4f16_1-MLC").build();
        when(providers.forTurn(USER, p.getId())).thenReturn(p);
        answers(ai, com.learnai.FeatureTestSupport.withReasons(caps("""
                {"documents":false}"""), """
                {"documents":"notRunning"}"""));

        assertUnavailable(catchThrowable(() -> service.create(USER, new CreateEvalRunRequest(p.getId(), "core",
                        EvalMode.QUICK))), "documents", "notRunning",
                "Model Test needs Documents for its document questions. Documents cannot be used right now because "
                        + "Ollama is not running. Run ./start.sh in the Lumen folder.");
        verifyNoInteractions(runs);
    }

    @Test
    void refusedForTheHostProviderWhileHostChatIsOff() {
        ModelProviderRepository repo = mock(ModelProviderRepository.class);
        ModelProvider host = ModelProvider.builder().id(UUID.randomUUID()).userId(USER).kind(ProviderKind.HOST)
                .model("llama3.2").build();
        when(repo.findByIdAndUserId(host.getId(), USER)).thenReturn(Optional.of(host));
        EvalServiceImpl withRealProviders = new EvalServiceImpl(runs, mock(EvalResultRepository.class),
                new ProviderServiceImpl(repo, ai, new AiFeatures(ai), JSON, noTx()), new AiFeatures(ai),
                mock(HarnessTurnRepository.class), mock(TurnStore.class), mock(TurnOutcomeService.class),
                mock(TurnRegistry.class), ai, mock(EvalMapper.class), JSON, noTx());
        answers(ai, caps("""
                {"hostChat":false,"documents":true}"""));

        assertUnavailable(catchThrowable(() -> withRealProviders.create(USER, new CreateEvalRunRequest(host.getId(),
                "core", EvalMode.QUICK))), "hostChat", AiFeatures.Feature.HOST_CHAT.message);
        verifyNoInteractions(runs);
    }
}
