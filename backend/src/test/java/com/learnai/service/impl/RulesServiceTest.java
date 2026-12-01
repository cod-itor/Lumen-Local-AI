package com.learnai.service.impl;

import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.config.AppProperties;
import com.learnai.dto.request.UpdateRulesRequest;
import com.learnai.dto.response.RulesDto;
import com.learnai.entity.UserSettings;
import com.learnai.exception.ApiException;
import com.learnai.repository.UserRepository;
import com.learnai.repository.UserSettingsRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.noTx;
import static com.learnai.FeatureTestSupport.props;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/** GET / PATCH /api/rules: the AI service's catalogue with this account's switches (rules panel). */
class RulesServiceTest {

    private static final UUID USER = UUID.randomUUID();
    private static final String CATALOG = """
            {"rulesVersion":"rules-1","groups":[
              {"id":"SAFETY","title":{"EN":"Safety","KM":"សុវត្ថិភាព"},"description":{"EN":"Topics","KM":"ប្រធានបទ"},
               "rules":[
                 {"id":"guard.violence","title":{"EN":"Violence","KM":"អំពើហិង្សា"},"description":{"EN":"d","KM":"ឃ"},"locked":false},
                 {"id":"guard.csam","title":{"EN":"Minors","KM":"អនីតិជន"},"description":{"EN":"d","KM":"ឃ"},"locked":true,
                  "lockedReason":{"EN":"Never switchable.","KM":"មិនអាចបិទបាន។"}}]},
              {"id":"QUALITY","title":{"EN":"Answer quality"},"description":"Plain","rules":[
                 {"id":"style.house","title":{"EN":"House style","KM":"រចនាប័ទ្ម"},"description":{"EN":"d","KM":"ឃ"},"locked":false}]}]}""";

    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final UserSettingsRepository settingsRepo = mock(UserSettingsRepository.class);
    private final UserSettings settings = UserSettings.builder().build();

    private RulesServiceImpl service(boolean toggles) {
        AppProperties p = props();
        AppProperties withToggles = new AppProperties(p.publicUrl(), p.jwt(), p.aiService(), p.storageDir(),
                p.maxUploadMb(), p.userStorageQuotaMb(), new AppProperties.Harness(10, 32, false, false, "", toggles),
                p.adminEmails());
        return new RulesServiceImpl(ai, settingsRepo, mock(UserRepository.class), withToggles, noTx(), JSON);
    }

    @BeforeEach
    void setUp() {
        when(ai.rulesCatalog()).thenReturn(JSON.readTree(CATALOG));
        when(ai.capabilities()).thenReturn(JSON.readTree("""
                {"rulesVersion":"rules-1","features":{}}"""));
        when(settingsRepo.findById(USER)).thenReturn(Optional.of(settings));
        when(settingsRepo.save(any())).thenAnswer(i -> i.getArgument(0));
    }

    private void stored(String json) {
        settings.setDisabledRules(JSON.readTree(json));
    }

    private static RulesDto.Rule rule(RulesDto dto, String id) {
        return dto.groups().stream().flatMap(g -> g.rules().stream()).filter(r -> r.id().equals(id)).findFirst()
                .orElseThrow();
    }

    @Test
    void theListIsTheCatalogueWithThisAccountsSwitches() {
        stored("""
                ["style.house","guard.csam","gone.rule","style.house",7]""");

        RulesDto dto = service(true).get(USER);

        assertThat(dto.canSwitch()).isTrue();
        assertThat(dto.rulesVersion()).isEqualTo("rules-1");
        // a locked id, an id no longer in the catalogue, a repeat and a non-string never count as off
        assertThat(dto.disabled()).containsExactly("style.house");
        assertThat(dto.groups()).extracting(RulesDto.Group::id).containsExactly("SAFETY", "QUALITY");
        assertThat(dto.groups().get(0).title()).isEqualTo(Map.of("EN", "Safety", "KM", "សុវត្ថិភាព"));
        assertThat(dto.groups().get(1).title()).isEqualTo(Map.of("EN", "Answer quality", "KM", "Answer quality"));
        assertThat(dto.groups().get(1).description()).isEqualTo(Map.of("EN", "Plain", "KM", "Plain"));
        assertThat(rule(dto, "style.house").enabled()).isFalse();
        assertThat(rule(dto, "guard.violence").enabled()).isTrue();
        assertThat(rule(dto, "guard.violence").lockedReason()).isNull();
        RulesDto.Rule csam = rule(dto, "guard.csam");
        assertThat(csam.locked()).isTrue();
        assertThat(csam.enabled()).isTrue();
        assertThat(csam.lockedReason()).isEqualTo(Map.of("EN", "Never switchable.", "KM", "មិនអាចបិទបាន។"));
    }

    @Test
    void aSwitchedOffRuleIsSavedAndShown() {
        RulesDto dto = service(true).update(USER, new UpdateRulesRequest(List.of("guard.violence", "style.house",
                "guard.violence")));

        assertThat(dto.disabled()).containsExactly("guard.violence", "style.house");
        assertThat(settings.getDisabledRules()).isEqualTo(JSON.readTree("""
                ["guard.violence","style.house"]"""));
        assertThat(rule(dto, "guard.violence").enabled()).isFalse();
    }

    @Test
    void anEmptyListTurnsEverythingBackOn() {
        stored("""
                ["guard.violence"]""");
        RulesDto dto = service(true).update(USER, new UpdateRulesRequest(List.of()));
        assertThat(dto.disabled()).isEmpty();
        assertThat(settings.getDisabledRules()).isEqualTo(JSON.createArrayNode());
    }

    @Test
    void unknownAndLockedIdsAreRefusedAndNothingIsSaved() {
        ApiException e = catchThrowableOfType(ApiException.class, () -> service(true).update(USER,
                new UpdateRulesRequest(List.of("guard.violence", "guard.csam", "made.up"))));

        assertThat(e.getStatus().value()).isEqualTo(400);
        assertThat(e.getCode()).isEqualTo("VALIDATION_ERROR");
        assertThat(e.getDetails()).containsEntry("unknown", List.of("made.up"))
                .containsEntry("locked", List.of("guard.csam"))
                .containsKey("fields");
        verify(settingsRepo, never()).save(any());
    }

    @Test
    void whileSwitchingIsNotAllowedNothingIsOffAndPatchIsForbidden() {
        stored("""
                ["guard.violence"]""");
        RulesServiceImpl s = service(false);

        RulesDto dto = s.get(USER);
        assertThat(dto.canSwitch()).isFalse();
        assertThat(dto.disabled()).isEmpty();
        assertThat(rule(dto, "guard.violence").enabled()).isTrue();
        assertThat(dto.groups()).hasSize(2); // the full list, read-only

        ApiException e = catchThrowableOfType(ApiException.class,
                () -> s.update(USER, new UpdateRulesRequest(List.of("made.up"))));
        assertThat(e.getStatus().value()).isEqualTo(403);
        assertThat(e.getCode()).isEqualTo("FORBIDDEN");
        verify(settingsRepo, never()).save(any());
    }

    @Test
    void withoutTheAiServiceThereIsNoList() {
        when(ai.rulesCatalog()).thenThrow(AiServiceException.unavailable());
        AiServiceException e = catchThrowableOfType(AiServiceException.class, () -> service(true).get(USER));
        assertThat(e.getCode()).isEqualTo("AI_SERVICE_UNAVAILABLE");

        doReturn(JSON.readTree("""
                {"rulesVersion":"rules-1"}""")).when(ai).rulesCatalog();
        assertThat(catchThrowableOfType(AiServiceException.class, () -> service(true).get(USER)).getCode())
                .isEqualTo("AI_SERVICE_UNAVAILABLE");
    }

    @Test
    void theCatalogueIsKeptUntilTheRulesVersionChanges() {
        RulesServiceImpl s = service(true);
        s.get(USER);
        s.get(USER);
        verify(ai, times(1)).rulesCatalog();

        when(ai.capabilities()).thenReturn(JSON.readTree("""
                {"rulesVersion":"rules-2","features":{}}"""));
        s.get(USER);
        verify(ai, times(2)).rulesCatalog();
    }

    @Test
    void theAiServiceIsNotAskedForAForbiddenChange() {
        catchThrowableOfType(ApiException.class, () -> service(false).update(USER, new UpdateRulesRequest(List.of())));
        verifyNoInteractions(ai);
    }
}
