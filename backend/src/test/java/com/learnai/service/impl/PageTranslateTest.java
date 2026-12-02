package com.learnai.service.impl;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.config.PagesProperties;
import com.learnai.dto.request.PageRequests;
import com.learnai.dto.response.PageDtos.PageProposalDto;
import com.learnai.entity.PageDoc;
import com.learnai.entity.PageProposal;
import com.learnai.entity.enums.PageOrigin;
import com.learnai.entity.enums.ProposalJoin;
import com.learnai.entity.enums.ProposalKind;
import com.learnai.entity.enums.ProposalStatus;
import com.learnai.exception.ApiException;
import com.learnai.harness.TurnContext;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.DocumentRepository;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.repository.MessageRepository;
import com.learnai.repository.PageDocRepository;
import com.learnai.repository.PageProposalRepository;
import com.learnai.repository.PageVersionRepository;
import com.learnai.service.HarnessService;
import com.learnai.service.ProviderService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.JsonNode;

import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** §6.13 POST /api/pages/{id}/translate: a TRANSLATE proposal, or with preview only the text. */
class PageTranslateTest {

    private static final UUID USER = UUID.randomUUID();
    private static final PagesProperties LIMITS = new PagesProperties(256, 200, 30, 50, 10, 12);

    private final PageDocRepository pages = mock(PageDocRepository.class);
    private final PageProposalRepository proposals = mock(PageProposalRepository.class);
    private final HarnessTurnRepository turns = mock(HarnessTurnRepository.class);
    private final PageServiceImpl service = new PageServiceImpl(pages, mock(PageVersionRepository.class), proposals,
            mock(ChatRepository.class), mock(DocumentRepository.class), mock(MessageRepository.class), turns, LIMITS);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final PageAiServiceImpl pageAi = new PageAiServiceImpl(service, mock(HarnessService.class), turns,
            mock(ProviderService.class), mock(TurnContext.class), ai, JSON);
    private final UUID group = UUID.randomUUID();
    private PageDoc page;

    private static final JsonNode RANGE = JSON.readTree("""
            {"kind":"RANGE","quote":"Rivers are long.","prefix":"","suffix":"","inline":true}""");

    @BeforeEach
    void setUp() {
        page = PageDoc.builder().id(UUID.randomUUID()).userId(USER).title("Rivers").content("Rivers are long.")
                .revision(3).origin(PageOrigin.BLANK).build();
        when(pages.findByIdAndUserId(page.getId(), USER)).thenReturn(Optional.of(page));
        when(pages.findForUpdate(page.getId())).thenReturn(Optional.of(page));
        when(turns.findOpenByLockKey(anyString())).thenReturn(java.util.List.of());
        when(proposals.saveAndFlush(any())).thenAnswer(inv -> {
            PageProposal x = inv.getArgument(0);
            x.setId(UUID.randomUUID());
            return x;
        });
        when(ai.translate(anyString(), anyString(), anyString())).thenReturn(JSON.readTree("{\"text\":\"ទន្លេវែង។\"}"));
    }

    private PageRequests.TranslatePage request(String text, JsonNode anchor, UUID groupId, JsonNode part,
                                               Boolean preview) {
        return new PageRequests.TranslatePage(text, "KM", anchor, groupId, part, preview);
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> details(ApiException e) {
        return e.getDetails() instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
    }

    @Test
    void aTranslationIsAPendingTranslateProposal() {
        Object out = pageAi.translate(USER, page.getId(), request("Rivers are long.", RANGE, group,
                JSON.readTree("{\"index\":1,\"total\":2}"), null));
        PageProposalDto p = (PageProposalDto) out;
        assertThat(p.kind()).isEqualTo(ProposalKind.TRANSLATE);
        assertThat(p.text()).isEqualTo("ទន្លេវែង។");
        assertThat(p.join()).isEqualTo(ProposalJoin.INLINE);
        assertThat(p.warnings().get(0).asString()).isEqualTo("MACHINE_TRANSLATED");
        assertThat(p.autoAccept()).isFalse();
        assertThat(p.status()).isEqualTo(ProposalStatus.PENDING);
        assertThat(p.part().index()).isEqualTo(1);
        assertThat(p.groupId()).isEqualTo(group);
        assertThat(p.turnId()).isNull();
        verify(ai).translate("Rivers are long.", "EN", "KM");
        assertThat(page.getContent()).isEqualTo("Rivers are long.");
        assertThat(page.getRevision()).isEqualTo(3);
    }

    @Test
    void previewOnlyAnswersTheTextAndStoresNothing() {
        when(proposals.existsByPageIdAndStatusAndGroupIdNot(any(), any(), any())).thenReturn(true); // R3 ignored
        Object out = pageAi.translate(USER, page.getId(), new PageRequests.TranslatePage("ទន្លេ", "EN", null, null,
                null, true));
        assertThat(out).isEqualTo(Map.of("text", "ទន្លេវែង។"));
        verify(ai).translate("ទន្លេ", "KM", "EN");
        verify(proposals, never()).saveAndFlush(any());
        verify(pages, never()).findForUpdate(any());
        assertThatThrownBy(() -> pageAi.translate(UUID.randomUUID(), page.getId(),
                new PageRequests.TranslatePage("x", "EN", null, null, null, true)))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(404));
    }

    @Test
    void anotherWaitingGroupIsReviewBeforeAndAfterTheTranslator() {
        when(proposals.existsByPageIdAndStatusAndGroupIdNot(page.getId(), ProposalStatus.PENDING, group))
                .thenReturn(true);
        assertThatThrownBy(() -> pageAi.translate(USER, page.getId(), request("x", RANGE, group, null, null)))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(details(e)).containsEntry("currentState", "REVIEW"));
        verify(ai, never()).translate(anyString(), anyString(), anyString());

        // Free when checked, taken while the translator ran: nothing is stored.
        when(proposals.existsByPageIdAndStatusAndGroupIdNot(page.getId(), ProposalStatus.PENDING, group))
                .thenReturn(false, true);
        assertThatThrownBy(() -> pageAi.translate(USER, page.getId(), request("x", RANGE, group, null, null)))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(details(e)).containsEntry("currentState", "REVIEW"));
        verify(proposals, never()).saveAndFlush(any());
    }

    @Test
    void theTranslatorOffIsFeatureUnavailableAndNothingIsStored() {
        when(ai.translate(anyString(), anyString(), anyString())).thenThrow(new AiServiceException(
                HttpStatus.SERVICE_UNAVAILABLE, "FEATURE_UNAVAILABLE", "off", false,
                AiFeatures.details("translation", "notInstalled")));
        assertThatThrownBy(() -> pageAi.translate(USER, page.getId(), request("x", RANGE, group, null, null)))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.getCode()).isEqualTo("FEATURE_UNAVAILABLE");
                    assertThat(details(e)).containsEntry("feature", "translation");
                });
        verify(proposals, never()).saveAndFlush(any());
    }

    @Test
    void shapesAreChecked() {
        for (PageRequests.TranslatePage bad : new PageRequests.TranslatePage[] {
                request("", RANGE, group, null, null),
                request("x", null, group, null, null),
                request("x", JSON.readTree("{\"kind\":\"END\"}"), group, null, null),
                request("x", RANGE, null, null, null),
                request("x", RANGE, group, JSON.readTree("{\"index\":3,\"total\":2}"), null),
                request("", null, null, null, true)}) {
            assertThatThrownBy(() -> pageAi.translate(USER, page.getId(), bad)).as(bad.toString())
                    .isInstanceOfSatisfying(ApiException.class,
                            e -> assertThat(e.getStatus().value()).isEqualTo(400));
        }
        verify(ai, never()).translate(anyString(), anyString(), anyString());
    }

    @Test
    void overSixThousandCharactersIs413() {
        String khmer = "ក".repeat(6001); // code points, not bytes
        assertThatThrownBy(() -> pageAi.translate(USER, page.getId(), request(khmer, null, null, null, true)))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.getStatus()).isEqualTo(HttpStatus.PAYLOAD_TOO_LARGE);
                    assertThat(e.getDetails()).isEqualTo(Map.of("maxChars", 6000, "chars", 6001));
                });
        assertThat(pageAi.translate(USER, page.getId(), request("ក".repeat(6000), null, null, null, true)))
                .isNotNull();
        verify(ai).translate(anyString(), anyString(), anyString());
    }
}
