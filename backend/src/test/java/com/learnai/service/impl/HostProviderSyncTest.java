package com.learnai.service.impl;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.client.AiEvent;
import com.learnai.dto.request.CreateProviderRequest;
import com.learnai.dto.request.ProviderTestResultRequest;
import com.learnai.dto.request.UpdateProviderRequest;
import com.learnai.dto.request.UpdateSettingsRequest;
import com.learnai.dto.response.ProviderDto;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.UserSettings;
import com.learnai.entity.enums.ProviderKind;
import com.learnai.entity.enums.ProviderStatus;
import com.learnai.mapper.UserMapper;
import com.learnai.repository.ModelProviderRepository;
import com.learnai.repository.UserRepository;
import com.learnai.repository.UserSettingsRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import reactor.core.publisher.Flux;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.answers;
import static com.learnai.FeatureTestSupport.assertUnavailable;
import static com.learnai.FeatureTestSupport.caps;
import static com.learnai.FeatureTestSupport.noTx;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** One automatic HOST row per chat model installed on the host, as the AI service reports them. */
class HostProviderSyncTest {

    private static final UUID USER = UUID.randomUUID();
    private static final String HOST_ON_LLAMA = """
            {"hostChat":true,"documents":true,"webSearch":true}""";
    private static final String HOST_OFF = """
            {"hostChat":false,"documents":true,"webSearch":true}""";

    private final ModelProviderRepository repo = mock(ModelProviderRepository.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final ProviderServiceImpl service = new ProviderServiceImpl(repo, ai, new AiFeatures(ai), JSON, noTx());
    private final List<ModelProvider> rows = new ArrayList<>();

    @BeforeEach
    void inMemoryRepository() {
        when(repo.findByUserIdOrderByCreatedAtAsc(USER)).thenAnswer(i -> List.copyOf(rows));
        when(repo.findByIdAndUserId(any(), eq(USER)))
                .thenAnswer(i -> rows.stream().filter(p -> p.getId().equals(i.getArgument(0))).findFirst());
        when(repo.findByUserIdAndDefaultProviderTrue(USER))
                .thenAnswer(i -> rows.stream().filter(ModelProvider::isDefaultProvider).findFirst());
        when(repo.findById(any()))
                .thenAnswer(i -> rows.stream().filter(p -> p.getId().equals(i.getArgument(0))).findFirst());
        when(repo.saveAndFlush(any())).thenAnswer(i -> {
            ModelProvider p = i.getArgument(0);
            if (p.getId() == null) p.setId(UUID.randomUUID());
            if (!rows.contains(p)) rows.add(p);
            return p;
        });
        when(repo.lockUser(USER)).thenReturn(1);
        when(repo.findForUpdate(any()))
                .thenAnswer(i -> rows.stream().filter(p -> p.getId().equals(i.getArgument(0))).findFirst());
        doAnswer(i -> rows.remove((ModelProvider) i.getArgument(0))).when(repo).delete(any(ModelProvider.class));
        when(repo.clearDefault(USER)).thenAnswer(i -> {
            rows.forEach(p -> p.setDefaultProvider(false));
            return 1;
        });
        when(ai.profile(anyString(), anyString(), any()))
                .thenAnswer(i -> JSON.readTree("{\"family\":\"" + i.getArgument(1) + "\",\"contextWindow\":8192}"));
    }

    private ModelProvider row(ProviderKind kind, String model, boolean isDefault) {
        ModelProvider p = ModelProvider.builder().id(UUID.randomUUID()).userId(USER).kind(kind)
                .name(kind == ProviderKind.HOST ? "Host model" : "My model").model(model)
                .modelProfile(JSON.readTree("{\"family\":\"" + model + "\"}")).profileOverrides(JSON.createObjectNode())
                .defaultProvider(isDefault).status(ProviderStatus.OK).lastTestMessage("Connection works.")
                .lastTestedAt(Instant.now()).createdAt(Instant.now().plusMillis(rows.size())).build();
        rows.add(p);
        return p;
    }

    private ProviderDto dto(List<ProviderDto> list, ModelProvider p) {
        return list.stream().filter(d -> d.id().equals(p.getId())).findFirst().orElseThrow();
    }

    private List<ModelProvider> hostRows() {
        return rows.stream().filter(p -> p.getKind() == ProviderKind.HOST).toList();
    }

    @Test
    void everyInstalledChatModelGetsItsOwnRow() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", true);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2", "qwen3.5:9b"));

        List<ProviderDto> list = service.list(USER);

        assertThat(hostRows()).extracting(ModelProvider::getModel).containsExactly("llama3.2", "qwen3.5:9b");
        assertThat(host.getName()).isEqualTo("llama3.2"); // the old "Host model" row is renamed to its model
        assertThat(host.isDefaultProvider()).isTrue();
        ModelProvider qwen = hostRows().get(1);
        assertThat(qwen.getName()).isEqualTo("qwen3.5:9b");
        assertThat(qwen.isDefaultProvider()).isFalse();
        assertThat(qwen.getModelProfile().path("family").asString()).isEqualTo("qwen3.5:9b"); // its own profile
        ProviderDto d = dto(list, qwen);
        assertThat(d.available()).isTrue();
        assertThat(d.features().chat()).isTrue();
        assertThat(d.status()).isEqualTo(ProviderStatus.UNTESTED);

        service.list(USER); // nothing new: no second row, no second profile call
        assertThat(hostRows()).hasSize(2);
        verify(ai).profile("HOST", "qwen3.5:9b", null);
    }

    @Test
    void aNewAccountGetsARowPerModelWithTheAiDefaultAsItsDefault() {
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2", "qwen3.5:9b"));

        service.list(USER);

        assertThat(hostRows()).extracting(ModelProvider::getModel).containsExactly("llama3.2", "qwen3.5:9b");
        assertThat(rows.stream().filter(ModelProvider::isDefaultProvider)).extracting(ModelProvider::getModel)
                .containsExactly("llama3.2");
    }

    @Test
    void theLatestTagIsTheSameModel() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", true);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2:latest"));

        assertThat(dto(service.list(USER), host).available()).isTrue();
        assertThat(hostRows()).containsExactly(host);
        assertThat(service.forTurn(USER, host.getId())).isSameAs(host);
    }

    @Test
    void aRemovedModelThatWasUsedIsKeptAsNotAvailable() {
        ModelProvider llama = row(ProviderKind.HOST, "llama3.2", true);
        ModelProvider qwen = row(ProviderKind.HOST, "qwen3.5:9b", false);
        when(repo.hasHistory(llama.getId())).thenReturn(true);
        answers(ai, caps(HOST_ON_LLAMA, "qwen3.5:9b"));

        ProviderDto d = dto(service.list(USER), llama);

        assertThat(rows).contains(llama);
        assertThat(d.available()).isFalse();
        assertThat(d.status()).isEqualTo(ProviderStatus.FAILED);
        assertThat(d.features().chat()).isFalse();
        assertThat(d.lastTestMessage()).startsWith("llama3.2 is not installed on this computer any more.");
        assertThat(llama.getStatus()).isEqualTo(ProviderStatus.OK); // only the DTO says FAILED
        assertThat(qwen.isDefaultProvider()).isTrue(); // the default moved to a model that can answer
        assertThat(llama.isDefaultProvider()).isFalse();

        Throwable refused = catchThrowable(() -> service.forTurn(USER, llama.getId()));
        assertThat(refused).isInstanceOf(com.learnai.exception.ApiException.class).hasMessage(d.lastTestMessage());
        assertThat(((com.learnai.exception.ApiException) refused).getCode()).isEqualTo("FEATURE_UNAVAILABLE");
        assertThat(((com.learnai.exception.ApiException) refused).getDetails()).isEqualTo(
                java.util.Map.of("feature", "hostChat", "reason", "notInstalled", "model", "llama3.2"));
        assertThat(catchThrowable(() -> service.setDefault(USER, llama.getId())))
                .isInstanceOf(com.learnai.exception.ApiException.class);
        service.delete(USER, llama.getId()); // a row that cannot answer any more can be removed
        assertThat(rows).doesNotContain(llama);
        assertThat(((com.learnai.exception.ApiException) catchThrowable(() -> service.delete(USER, qwen.getId())))
                .getCode()).isEqualTo("CANNOT_DELETE_HOST");
    }

    @Test
    void aRemovedModelThatWasNeverUsedLosesItsRow() {
        ModelProvider llama = row(ProviderKind.HOST, "llama3.2", false);
        ModelProvider qwen = row(ProviderKind.HOST, "qwen3.5:9b", true);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));

        service.list(USER);

        assertThat(rows).containsExactly(llama);
        assertThat(llama.isDefaultProvider()).isTrue();
        assertThat(qwen.isDefaultProvider()).isTrue(); // the deleted copy is untouched; the row is gone
    }

    @Test
    void aTurnRunsTheModelOfItsOwnRow() {
        ModelProvider llama = row(ProviderKind.HOST, "llama3.2", true);
        ModelProvider qwen = row(ProviderKind.HOST, "qwen3.5:9b", false);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2", "qwen3.5:9b"));

        assertThat(service.forTurn(USER, qwen.getId())).isSameAs(qwen); // also what a Model Test run starts with
        assertThat(service.forTurn(USER, llama.getId())).isSameAs(llama);
        assertThat(qwen.getModel()).isEqualTo("qwen3.5:9b");
    }

    @Test
    void anotherAccountCannotUseOrChangeTheseRows() {
        ModelProvider qwen = row(ProviderKind.HOST, "qwen3.5:9b", true);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2", "qwen3.5:9b"));
        UUID other = UUID.randomUUID();

        for (Runnable call : List.<Runnable>of(() -> service.forTurn(other, qwen.getId()),
                () -> service.setDefault(other, qwen.getId()), () -> service.delete(other, qwen.getId()),
                () -> service.test(other, qwen.getId()))) {
            assertThat(((com.learnai.exception.ApiException) catchThrowable(call::run)).getStatus())
                    .isEqualTo(HttpStatus.NOT_FOUND);
        }
        assertThat(rows).containsExactly(qwen);
    }

    @Test
    void aHostRowKeepsItsModel() {
        ModelProvider qwen = row(ProviderKind.HOST, "qwen3.5:9b", true);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2", "qwen3.5:9b"));

        assertThat(catchThrowable(() -> service.update(USER, qwen.getId(),
                new UpdateProviderRequest(null, null, "llama3.2", null))))
                .isInstanceOf(com.learnai.exception.ApiException.class);
        service.update(USER, qwen.getId(), new UpdateProviderRequest("Qwen big", null, null, null));
        assertThat(qwen.getName()).isEqualTo("Qwen big");
        assertThat(qwen.getModel()).isEqualTo("qwen3.5:9b");
    }

    @Test
    void hostRowKeepsAModelTheServerStillServes() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", true);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));

        service.list(USER);

        assertThat(host.getModel()).isEqualTo("llama3.2");
        assertThat(host.getStatus()).isEqualTo(ProviderStatus.OK);
        verify(ai, never()).profile(anyString(), anyString(), any());
    }

    @Test
    void hostRowIsDisabledAndNotDefaultWhileHostChatIsOff() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", true);
        ModelProvider browser = row(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC", false);
        answers(ai, caps(HOST_OFF));

        List<ProviderDto> list = service.list(USER);

        assertThat(host.isDefaultProvider()).isFalse();
        assertThat(browser.isDefaultProvider()).isTrue();
        ProviderDto h = dto(list, host);
        assertThat(h.isDefault()).isFalse();
        assertThat(h.status()).isEqualTo(ProviderStatus.FAILED);
        assertThat(h.lastTestMessage()).isEqualTo(AiFeatures.Feature.HOST_CHAT.message);
        assertThat(h.features().chat()).isFalse();
        assertThat(h.features().learning()).isFalse();
        assertThat(h.features().documents()).isFalse();
        assertThat(host.getStatus()).isEqualTo(ProviderStatus.OK); // only the DTO says FAILED
        ProviderDto b = dto(list, browser);
        assertThat(b.isDefault()).isTrue();
        assertThat(b.features().chat()).isTrue();
        assertThat(b.features().documents()).isTrue();
    }

    @Test
    void anOnlyHostRowIsNotTheDefaultWhileHostChatIsOff() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", true);
        answers(ai, caps(HOST_OFF));

        assertThat(dto(service.list(USER), host).isDefault()).isFalse();
        assertThat(service.defaultProviderId(USER)).isNull();
    }

    @Test
    void hostRowIsTheDefaultAgainWhenHostChatComesBackAndThereIsNoOther() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", false);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));

        assertThat(dto(service.list(USER), host).isDefault()).isTrue();
    }

    @Test
    void theDefaultStaysWhereItWasMovedWhenHostChatComesBack() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", false);
        ModelProvider browser = row(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC", true);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));

        service.list(USER);

        assertThat(host.isDefaultProvider()).isFalse();
        assertThat(browser.isDefaultProvider()).isTrue();
    }

    /** The row as another request left it after `stale` was read; `findForUpdate` returns it from now on. */
    private ModelProvider current(ModelProvider stale, Consumer<ModelProvider> change) {
        ModelProvider c = ModelProvider.builder().id(stale.getId()).userId(USER).kind(stale.getKind())
                .name(stale.getName()).baseUrl(stale.getBaseUrl()).model(stale.getModel())
                .modelProfile(stale.getModelProfile().deepCopy()).profileOverrides(stale.getProfileOverrides().deepCopy())
                .profileRulesVersion(stale.getProfileRulesVersion()).defaultProvider(stale.isDefaultProvider())
                .status(stale.getStatus()).lastTestMessage(stale.getLastTestMessage())
                .lastTestedAt(stale.getLastTestedAt()).build();
        change.accept(c);
        when(repo.findForUpdate(stale.getId())).thenReturn(Optional.of(c));
        return c;
    }

    private void neverWritesAStaleCopy() {
        verify(repo, never()).saveAndFlush(any());
        verify(repo, never()).save(any());
    }

    @Test
    void aHostTestWritesOnlyTheTestFieldsOfTheRowReadAgain() {
        ModelProvider stale = row(ProviderKind.HOST, "llama3.2", true);
        stale.setStatus(ProviderStatus.UNTESTED);
        ModelProvider current = current(stale, c -> {
            c.setName("My host");
            c.setDefaultProvider(false);
        });
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));
        when(ai.generate(any())).thenReturn(Flux.just(new AiEvent("token", JSON.readTree("{\"text\":\"OK\"}"))));

        ProviderDto d = service.test(USER, stale.getId());

        assertThat(current.getStatus()).isEqualTo(ProviderStatus.OK);
        assertThat(current.getLastTestMessage()).isEqualTo("Connection works.");
        assertThat(current.getName()).isEqualTo("My host");
        assertThat(current.isDefaultProvider()).isFalse();
        assertThat(d.name()).isEqualTo("My host");
        neverWritesAStaleCopy();
    }

    @Test
    void aHostTestOfAModelTheSyncReplacedMeanwhileIsDropped() {
        ModelProvider stale = row(ProviderKind.HOST, "llama3.2", true);
        ModelProvider current = current(stale, c -> {
            c.setModel("qwen3.5:4b"); // the HOST sync ran during the 90 s test
            c.setStatus(ProviderStatus.UNTESTED);
            c.setLastTestMessage(null);
        });
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));
        when(ai.generate(any())).thenReturn(Flux.just(new AiEvent("token", JSON.readTree("{\"text\":\"OK\"}"))));

        service.test(USER, stale.getId());

        assertThat(current.getModel()).isEqualTo("qwen3.5:4b");
        assertThat(current.getStatus()).isEqualTo(ProviderStatus.UNTESTED);
        assertThat(current.getLastTestMessage()).isNull();
        neverWritesAStaleCopy();
    }

    @Test
    void aBrowserTestResultWritesOnlyItsFieldsOfTheRowReadAgain() {
        ModelProvider stale = row(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC", false);
        stale.setModelProfile(JSON.readTree("{\"contextWindow\":8192}"));
        ModelProvider current = current(stale, c -> {
            c.setName("Renamed");
            c.setDefaultProvider(true);
        });
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));

        service.testResult(USER, stale.getId(), new ProviderTestResultRequest(true,
                List.of(new ProviderTestResultRequest.Check("load", true, null)),
                new ProviderTestResultRequest.ModelInfo(null, null, null, null, 4096)));

        assertThat(current.getStatus()).isEqualTo(ProviderStatus.OK);
        assertThat(current.getProfileOverrides().path("contextWindow").asInt()).isEqualTo(4096);
        assertThat(current.getModelProfile().path("contextWindow").asInt()).isEqualTo(8192); // from the stubbed AI
        assertThat(current.getName()).isEqualTo("Renamed");
        assertThat(current.isDefaultProvider()).isTrue();
        neverWritesAStaleCopy();
    }

    @Test
    void anUpdateChangesOnlyTheNamedFieldsOfTheRowReadAgain() {
        ModelProvider stale = row(ProviderKind.HOST, "llama3.2", false);
        ModelProvider current = current(stale, c -> {
            c.setModel("qwen3.5:4b");
            c.setDefaultProvider(true);
        });

        service.update(USER, stale.getId(), new UpdateProviderRequest("Renamed", null, null, null));

        assertThat(current.getName()).isEqualTo("Renamed");
        assertThat(current.getModel()).isEqualTo("qwen3.5:4b");
        assertThat(current.isDefaultProvider()).isTrue();
        neverWritesAStaleCopy();
    }

    @Test
    void aNewProfileGoesToTheRowReadAgainUnlessItsModelChanged() {
        ModelProvider stale = row(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC", true);
        stale.setProfileRulesVersion("rules-old");
        ModelProvider current = current(stale, c -> c.setName("Renamed"));
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));

        assertThat(service.loadFresh(USER, stale.getId())).isSameAs(current);
        assertThat(current.getProfileRulesVersion()).isEqualTo("rules-test");
        assertThat(current.getModelProfile().path("contextWindow").asInt()).isEqualTo(8192);
        assertThat(current.getName()).isEqualTo("Renamed");

        ModelProvider other = current(stale, c -> c.setModel("Llama-3.2-1B-Instruct-q4f16_1-MLC"));
        service.loadFresh(USER, stale.getId());
        assertThat(other.getProfileRulesVersion()).isEqualTo("rules-old");
        neverWritesAStaleCopy();
    }

    /** The rows another transaction commits while this one waits for the user lock. */
    private void committedWhileWaitingForTheLock(Runnable commit) {
        doAnswer(i -> {
            commit.run();
            return 1;
        }).when(repo).lockUser(USER);
    }

    @Test
    void aFirstProviderDecidesFromTheRowsCommittedBeforeItGotTheLock() {
        // The automatic HOST row was created by a list call while this create waited for the lock.
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));
        committedWhileWaitingForTheLock(() -> row(ProviderKind.HOST, "llama3.2", true));

        ModelProvider created = create(null);

        assertThat(created.isDefaultProvider()).isFalse();
        assertThat(rows.stream().filter(ModelProvider::isDefaultProvider).map(ModelProvider::getKind))
                .containsExactly(ProviderKind.HOST);
    }

    @Test
    void aListDecidesFromTheRowsCommittedBeforeItGotTheLock() {
        // A provider created (as the default) while the list waited: the list must not pick a second default.
        ModelProvider first = row(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC", false);
        answers(ai, caps(HOST_OFF));
        ModelProvider[] created = new ModelProvider[1];
        committedWhileWaitingForTheLock(() -> created[0] = row(ProviderKind.LOCAL_OLLAMA, "qwen3.5:2b", true));

        service.list(USER);

        assertThat(first.isDefaultProvider()).isFalse();
        assertThat(rows.stream().filter(ModelProvider::isDefaultProvider)).containsExactly(created[0]);
    }

    @Test
    void everyChangeOfTheDefaultTakesTheUserLockBeforeItReadsTheRows() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", false);
        ModelProvider browser = row(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC", true);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));
        List<String> calls = new ArrayList<>();
        doAnswer(i -> {
            calls.add("lock");
            return 1;
        }).when(repo).lockUser(USER);
        doAnswer(i -> {
            calls.add("read");
            return List.copyOf(rows);
        }).when(repo).findByUserIdOrderByCreatedAtAsc(USER);
        doAnswer(i -> {
            calls.add("clear");
            rows.forEach(p -> p.setDefaultProvider(false));
            return 1;
        }).when(repo).clearDefault(USER);

        service.list(USER);
        assertThat(calls.subList(calls.indexOf("lock"), calls.size())).startsWith("lock", "read");
        calls.clear();
        create(false);
        assertThat(calls).startsWith("lock", "read");
        calls.clear();
        service.setDefault(USER, host.getId());
        assertThat(calls).containsExactly("lock", "clear");
        calls.clear();
        service.delete(USER, browser.getId());
        assertThat(calls).startsWith("lock", "read");
    }

    @Test
    void aNewHostRowIsCreatedUnderTheUserLockAndNotAsASecondDefault() {
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));
        ModelProvider[] other = new ModelProvider[1];
        committedWhileWaitingForTheLock(() -> {
            if (other[0] == null) other[0] = row(ProviderKind.LOCAL_OLLAMA, "qwen3.5:2b", true);
        });

        List<ProviderDto> list = service.list(USER);

        assertThat(list).hasSize(2);
        assertThat(rows.stream().filter(ModelProvider::isDefaultProvider)).containsExactly(other[0]);
    }

    @Test
    void theHostSyncCommitsInItsOwnTransaction() {
        // A caller's transaction (Model Test start) must not keep the user lock through its own AI calls.
        List<Integer> propagation = new ArrayList<>();
        ProviderServiceImpl recorded = new ProviderServiceImpl(repo, ai, new AiFeatures(ai), JSON,
                new org.springframework.transaction.support.TransactionTemplate(
                        new org.springframework.transaction.PlatformTransactionManager() {
                            @Override
                            public org.springframework.transaction.TransactionStatus getTransaction(
                                    org.springframework.transaction.TransactionDefinition d) {
                                propagation.add(d.getPropagationBehavior());
                                return new org.springframework.transaction.support.SimpleTransactionStatus();
                            }

                            @Override
                            public void commit(org.springframework.transaction.TransactionStatus status) {
                                // nothing to commit
                            }

                            @Override
                            public void rollback(org.springframework.transaction.TransactionStatus status) {
                                // nothing to roll back
                            }
                        }));
        row(ProviderKind.HOST, "llama3.2", true);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2", "qwen3.5:4b"));

        recorded.list(USER);
        assertThat(hostRows()).hasSize(2);
        assertThat(propagation).first().isEqualTo(
                org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    @Test
    void settingTheDefaultReadsTheCapabilitiesBeforeTheLockAndNotAfter() {
        // PATCH /settings holds the lock until it commits: a slow /capabilities must not run while it is held.
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", false);
        row(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC", true);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));
        org.mockito.InOrder order = org.mockito.Mockito.inOrder(ai, repo);

        settings().update(USER, defaultProvider(host.getId()));

        order.verify(ai).capabilities();
        order.verify(repo).lockUser(USER);
        order.verify(ai, never()).capabilities();
        assertThat(host.isDefaultProvider()).isTrue();
    }

    private static ProviderTestResultRequest okResult(String modelName) {
        return new ProviderTestResultRequest(true, List.of(new ProviderTestResultRequest.Check("load", true, null)),
                new ProviderTestResultRequest.ModelInfo(modelName, null, null, null, null));
    }

    @Test
    void aTestResultForAModelTheRowNoLongerHasIsNotRecorded() {
        ModelProvider ollama = row(ProviderKind.LOCAL_OLLAMA, "qwen3.5:4b", true); // edited while the test ran
        ollama.setStatus(ProviderStatus.UNTESTED);
        ollama.setLastTestMessage(null);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));

        ProviderDto d = service.testResult(USER, ollama.getId(), okResult("qwen3.5:2b"));

        assertThat(d.status()).isEqualTo(ProviderStatus.UNTESTED);
        assertThat(ollama.getStatus()).isEqualTo(ProviderStatus.UNTESTED);
        assertThat(ollama.getLastTestMessage()).isNull();
        verify(repo, never()).findForUpdate(any());
        verify(ai, never()).profile(anyString(), anyString(), any());
    }

    @Test
    void aTestResultNamingTheRowsModelIsRecorded() {
        ModelProvider ollama = row(ProviderKind.LOCAL_OLLAMA, "qwen3.5:2b", true);
        ollama.setStatus(ProviderStatus.UNTESTED);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));

        service.testResult(USER, ollama.getId(), okResult(" qwen3.5:2b "));

        assertThat(ollama.getStatus()).isEqualTo(ProviderStatus.OK);
        assertThat(ollama.getLastTestMessage()).isEqualTo("Connection works.");
    }

    @Test
    void aBrowserTestResultMayNameTheOtherBuildOfItsCatalogEntry() {
        ModelProvider browser = row(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC", true);
        browser.setStatus(ProviderStatus.UNTESTED);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));
        when(ai.catalog()).thenReturn(JSON.readTree("""
                {"browser":{"models":[{"id":"Qwen3.5-2B-q4f16_1-MLC","fallbackId":"Qwen3.5-2B-q4f32_1-MLC"}]}}"""));

        service.testResult(USER, browser.getId(), okResult("Qwen3.5-2B-q4f32_1-MLC"));
        assertThat(browser.getStatus()).isEqualTo(ProviderStatus.OK);

        browser.setStatus(ProviderStatus.UNTESTED);
        service.testResult(USER, browser.getId(), okResult("Llama-3.2-1B-Instruct-q4f16_1-MLC"));
        assertThat(browser.getStatus()).isEqualTo(ProviderStatus.UNTESTED);
    }

    private static final String HOST_NOT_RUNNING_TEXT = "Chat with the built-in model cannot be used right now "
            + "because Ollama is not running. Run ./start.sh in the Lumen folder.";

    @Test
    void aHostRowWhileOllamaIsStoppedSaysToStartLumen() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", true);
        answers(ai, com.learnai.FeatureTestSupport.withReasons(caps(HOST_OFF), """
                {"hostChat":"notRunning"}"""));

        assertThat(dto(service.list(USER), host).lastTestMessage()).isEqualTo(HOST_NOT_RUNNING_TEXT);
        assertUnavailable(catchThrowable(() -> service.forTurn(USER, host.getId())), "hostChat", "notRunning",
                HOST_NOT_RUNNING_TEXT);
    }

    private ModelProvider create(Boolean makeDefault) {
        ProviderDto d = service.create(USER, new CreateProviderRequest("My Ollama", ProviderKind.LOCAL_OLLAMA, null,
                "qwen3.5:2b", null, makeDefault));
        return rows.stream().filter(p -> p.getId().equals(d.id())).findFirst().orElseThrow();
    }

    @Test
    void aNewProviderIsNotTheDefaultWhenTheUserHasOne() {
        ModelProvider browser = row(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC", true);
        answers(ai, caps(HOST_OFF));

        assertThat(create(null).isDefaultProvider()).isFalse();
        assertThat(browser.isDefaultProvider()).isTrue();
    }

    @Test
    void aNewProviderIsTheDefaultWhenOnlyAHostRowThatCannotAnswerIsThere() {
        row(ProviderKind.HOST, "llama3.2", false); // already moved off by a list
        answers(ai, caps(HOST_OFF));
        assertThat(create(null).isDefaultProvider()).isTrue();
    }

    @Test
    void aNewProviderTakesTheDefaultFromAHostRowWhileHostChatIsOff() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", true); // no list since host chat went off
        answers(ai, caps(HOST_OFF));

        assertThat(create(null).isDefaultProvider()).isTrue();
        assertThat(host.isDefaultProvider()).isFalse();
    }

    @Test
    void aNewProviderLeavesAWorkingHostDefaultUnlessAsked() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", true);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));

        assertThat(create(false).isDefaultProvider()).isFalse();
        assertThat(host.isDefaultProvider()).isTrue();
        assertThat(create(true).isDefaultProvider()).isTrue();
        assertThat(host.isDefaultProvider()).isFalse();
    }

    @Test
    void deletingTheDefaultSkipsTheHostRowWhileHostChatIsOff() {
        row(ProviderKind.HOST, "llama3.2", false);
        ModelProvider browser = row(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC", true);
        ModelProvider ollama = row(ProviderKind.LOCAL_OLLAMA, "qwen3.5:2b", false);
        answers(ai, caps(HOST_OFF));

        service.delete(USER, browser.getId());

        assertThat(rows).doesNotContain(browser);
        assertThat(ollama.isDefaultProvider()).isTrue();
        assertThat(rows.stream().filter(ModelProvider::isDefaultProvider)).hasSize(1);
    }

    @Test
    void deletingTheDefaultPrefersTheHostRowWhileHostChatIsOn() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", false);
        ModelProvider browser = row(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC", true);
        row(ProviderKind.LOCAL_OLLAMA, "qwen3.5:2b", false);
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));

        service.delete(USER, browser.getId());

        assertThat(host.isDefaultProvider()).isTrue();
    }

    @Test
    void rowsStayAsTheyAreWhileTheAiServiceIsDown() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", true);
        when(ai.capabilities()).thenThrow(AiServiceException.unavailable());

        ProviderDto d = dto(service.list(USER), host);

        assertThat(host.isDefaultProvider()).isTrue();
        assertThat(d.status()).isEqualTo(ProviderStatus.OK);
        assertThat(d.features().chat()).isTrue();
    }

    @Test
    void theListStillLoadsWhenTheProfileCallFails() {
        answers(ai, caps(HOST_ON_LLAMA, "llama3.2"));
        when(ai.profile(anyString(), anyString(), any()))
                .thenThrow(new AiServiceException(HttpStatus.SERVICE_UNAVAILABLE, "AI_SERVICE_UNAVAILABLE", "down", true));

        assertThat(service.list(USER)).isEmpty();
    }

    @Test
    void aHostTurnIsRefusedWhileHostChatIsOff() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", true);
        answers(ai, caps(HOST_OFF));

        assertUnavailable(catchThrowable(() -> service.forTurn(USER, host.getId())), "hostChat",
                "The built-in chat model is not installed on this computer. Run ./setup.sh and tick Chat with the "
                        + "built-in model, or add your own model in Settings → Models.");
    }

    @Test
    void otherProvidersAreNotCheckedForATurn() {
        ModelProvider browser = row(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC", true);
        answers(ai, caps(HOST_OFF));

        assertThat(service.forTurn(USER, browser.getId())).isSameAs(browser);
    }

    @Test
    void theHostRowCannotBeMadeDefaultWhileHostChatIsOff() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", false);
        row(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC", true);
        answers(ai, caps(HOST_OFF));

        assertUnavailable(catchThrowable(() -> service.setDefault(USER, host.getId())), "hostChat",
                AiFeatures.Feature.HOST_CHAT.message);
        assertThat(host.isDefaultProvider()).isFalse();
    }

    private SettingsServiceImpl settings() {
        UserSettingsRepository settingsRepo = mock(UserSettingsRepository.class);
        when(settingsRepo.findById(USER)).thenReturn(java.util.Optional.of(UserSettings.builder().build()));
        return new SettingsServiceImpl(settingsRepo, mock(UserRepository.class), mock(UserMapper.class), repo, service);
    }

    private static UpdateSettingsRequest defaultProvider(UUID id) {
        return new UpdateSettingsRequest(null, null, null, null, null, null, null, null, null, id, null, null);
    }

    @Test
    void patchSettingsRefusesTheHostRowAsDefaultWhileHostChatIsOff() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", false);
        ModelProvider browser = row(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC", true);
        answers(ai, caps(HOST_OFF));

        assertUnavailable(catchThrowable(() -> settings().update(USER, defaultProvider(host.getId()))), "hostChat",
                AiFeatures.Feature.HOST_CHAT.message);
        assertThat(browser.isDefaultProvider()).isTrue();
        verify(repo, never()).clearDefault(USER);
    }

    @Test
    void patchSettingsMovesTheDefaultLikeTheProviderEndpoint() {
        ModelProvider host = row(ProviderKind.HOST, "llama3.2", true);
        ModelProvider browser = row(ProviderKind.BROWSER, "Qwen3.5-2B-q4f16_1-MLC", false);
        answers(ai, caps(HOST_OFF));

        settings().update(USER, defaultProvider(browser.getId()));

        assertThat(browser.isDefaultProvider()).isTrue();
        assertThat(host.isDefaultProvider()).isFalse();
    }
}
