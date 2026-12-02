package com.learnai.service.impl;

import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.config.PagesProperties;
import com.learnai.dto.request.CancelTurnRequest;
import com.learnai.dto.request.PageRequests;
import com.learnai.dto.response.PageDtos.PageDto;
import com.learnai.dto.response.PageDtos.PageLimits;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.PageDoc;
import com.learnai.entity.enums.PageOrigin;
import com.learnai.entity.enums.PageTitleSource;
import com.learnai.entity.enums.ProviderKind;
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
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** §6.13 writing plans, stop, delete with a running turn, and the AI part of the limits. */
class PageWritingTest {

    private static final UUID USER = UUID.randomUUID();
    private static final PagesProperties LIMITS = new PagesProperties(256, 3, 30, 50, 10, 12);

    private final PageDocRepository pages = mock(PageDocRepository.class);
    private final PageVersionRepository versions = mock(PageVersionRepository.class);
    private final PageProposalRepository proposals = mock(PageProposalRepository.class);
    private final HarnessTurnRepository turns = mock(HarnessTurnRepository.class);
    private final PageServiceImpl service = new PageServiceImpl(pages, versions, proposals,
            mock(ChatRepository.class), mock(DocumentRepository.class), mock(MessageRepository.class), turns, LIMITS);
    private final HarnessService harness = mock(HarnessService.class);
    private final ProviderService providers = mock(ProviderService.class);
    private final TurnContext ctx = mock(TurnContext.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final PageAiServiceImpl pageAi = new PageAiServiceImpl(service, harness, turns, providers, ctx, ai, JSON);

    private PageDoc page;
    private final UUID providerId = UUID.randomUUID();

    private static final String PLAN = """
            {"kind":"ESSAY","single":false,"length":"NORMAL","sections":{"min":3,"max":5},"topic":"Rivers",
             "requestEnglish":"an essay about rivers","requestLanguage":"EN",
             "template":{"title":"Rivers","sections":[{"title":"Intro","brief":"b","points":[]},
                                                       {"title":"End","brief":"c","points":["x"]}]}}""";

    @BeforeEach
    void setUp() {
        page = PageDoc.builder().id(UUID.randomUUID()).userId(USER).title("Untitled").content("")
                .origin(PageOrigin.BLANK).titleSource(PageTitleSource.DEFAULT).build();
        when(pages.findByIdAndUserId(page.getId(), USER)).thenReturn(Optional.of(page));
        when(pages.findForUpdate(page.getId())).thenReturn(Optional.of(page));
        when(pages.saveAndFlush(any())).thenAnswer(inv -> {
            PageDoc p = inv.getArgument(0);
            if (p.getId() == null) p.setId(UUID.randomUUID());
            return p;
        });
        when(proposals.findByPageIdAndStatusInOrderByCreatedAtAsc(any(), anyCollection())).thenReturn(List.of());
        when(turns.findOpenByLockKey(anyString())).thenReturn(List.of());
        when(providers.defaultProviderId(USER)).thenReturn(providerId);
        when(providers.loadFresh(USER, providerId)).thenReturn(ModelProvider.builder().id(providerId).userId(USER)
                .kind(ProviderKind.HOST).model("llama3.2").build());
        when(ctx.user(any())).thenReturn(JSON.createObjectNode().put("id", USER.toString()));
        when(ctx.disabledRules(any())).thenReturn(JSON.createArrayNode());
        when(ctx.provider(any())).thenReturn(JSON.createObjectNode().put("kind", "HOST"));
    }

    private void planAnswers(String guardAction, String plan) {
        when(ai.pagesPlan(any())).thenReturn(JSON.readTree("""
                {"guard":{"action":"%s","categories":["violence"],"refusal":"I can't help with that."},"plan":%s}"""
                .formatted(guardAction, plan)));
    }

    private void busy() {
        when(turns.findOpenByLockKey("page:" + page.getId())).thenReturn(List.of(UUID.randomUUID()));
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> details(ApiException e) {
        return e.getDetails() instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
    }

    // ------------------------------------------------------------------ POST writing

    @Test
    void aBriefIsPlannedAndStored() {
        planAnswers("ALLOW", PLAN);
        PageDto dto = pageAi.startWriting(USER, page.getId(), new PageRequests.StartWriting("  an essay about rivers "));

        ArgumentCaptor<JsonNode> req = ArgumentCaptor.forClass(JsonNode.class);
        verify(ai).pagesPlan(req.capture());
        assertThat(req.getValue().path("request").asString()).isEqualTo("an essay about rivers");
        assertThat(req.getValue().has("user")).isTrue();
        assertThat(req.getValue().has("disabledRules")).isTrue();
        assertThat(req.getValue().path("provider").path("kind").asString()).isEqualTo("HOST");
        JsonNode w = dto.writing();
        assertThat(w.path("request").asString()).isEqualTo("an essay about rivers");
        assertThat(w.path("plan").path("topic").asString()).isEqualTo("Rivers");
        assertThat(w.path("title").isNull()).isTrue();
        assertThat(w.path("items")).isEmpty();
        assertThat(w.path("startedAt").asString()).isNotBlank();
        assertThat(page.getContent()).isEmpty();
    }

    @Test
    void aSinglePlanGetsOneEmptyItem() {
        planAnswers("ALLOW", PLAN.replace("\"single\":false", "\"single\":true"));
        PageDto dto = pageAi.startWriting(USER, page.getId(), new PageRequests.StartWriting("a short letter"));
        JsonNode item = dto.writing().path("items").get(0);
        assertThat(item.path("id").asString()).isEqualTo("s1");
        assertThat(item.path("brief").asString()).isEqualTo("a short letter");
        assertThat(item.path("status").asString()).isEqualTo("EMPTY");
    }

    @Test
    void aBlockedBriefIs400GuardBlocked() {
        for (String action : new String[] {"BLOCK", "SUPPORT"}) {
            planAnswers(action, "null");
            assertThatThrownBy(() -> pageAi.startWriting(USER, page.getId(), new PageRequests.StartWriting("x")))
                    .isInstanceOfSatisfying(ApiException.class, e -> {
                        assertThat(e.getStatus()).isEqualTo(HttpStatus.BAD_REQUEST);
                        assertThat(e.getCode()).isEqualTo("GUARD_BLOCKED");
                        assertThat(details(e)).containsEntry("action", action).containsEntry("category", "violence")
                                .containsEntry("refusal", "I can't help with that.");
                    });
        }
        assertThat(page.getWriting()).isNull();
    }

    /** QA: the AI service sends the refusal as {EN, KM}; it was passed on as "". */
    @Test
    void aBlockedBriefPassesTheRefusalTextOn() {
        when(ai.pagesPlan(any())).thenReturn(JSON.readTree("""
                {"guard":{"action":"BLOCK","categories":["violence"],"refusal":{"EN":"I can't help.","KM":"ខ្ញុំមិនអាចជួយបានទេ។"}},
                 "plan":null}"""));
        assertThatThrownBy(() -> pageAi.startWriting(USER, page.getId(), new PageRequests.StartWriting("x")))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(details(e)).containsEntry("refusal", "I can't help."));
        when(ctx.user(any())).thenReturn(JSON.createObjectNode().put("outputLanguage", "KM"));
        assertThatThrownBy(() -> pageAi.startWriting(USER, page.getId(), new PageRequests.StartWriting("x")))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(details(e)).containsEntry("refusal", "ខ្ញុំមិនអាចជួយបានទេ។"));
    }

    @Test
    void aRunningTurnIsAiBusyBeforeAndAfterTheAiCall() {
        busy();
        assertThatThrownBy(() -> pageAi.startWriting(USER, page.getId(), new PageRequests.StartWriting("x")))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(details(e)).containsEntry("currentState", "AI_BUSY"));
        verify(ai, never()).pagesPlan(any());

        when(turns.findOpenByLockKey("page:" + page.getId())).thenReturn(List.of(), List.of(UUID.randomUUID()));
        planAnswers("ALLOW", PLAN);
        assertThatThrownBy(() -> pageAi.startWriting(USER, page.getId(), new PageRequests.StartWriting("x")))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(details(e)).containsEntry("currentState", "AI_BUSY"));
        assertThat(page.getWriting()).isNull();
    }

    @Test
    void briefLengthAndAiErrors() {
        assertThatThrownBy(() -> pageAi.startWriting(USER, page.getId(), new PageRequests.StartWriting("   ")))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(400));
        assertThatThrownBy(() -> pageAi.startWriting(USER, page.getId(),
                new PageRequests.StartWriting("ក".repeat(2001))))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(400));
        when(ai.pagesPlan(any())).thenThrow(new AiServiceException(HttpStatus.SERVICE_UNAVAILABLE,
                "AI_SERVICE_UNAVAILABLE", "down", true));
        assertThatThrownBy(() -> pageAi.startWriting(USER, page.getId(), new PageRequests.StartWriting("x")))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(503));
        assertThatThrownBy(() -> pageAi.startWriting(UUID.randomUUID(), page.getId(),
                new PageRequests.StartWriting("x")))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(404));
    }

    // ------------------------------------------------------------------ PATCH writing

    private void withOutline(String... statuses) {
        ObjectNode w = (ObjectNode) JSON.createObjectNode().put("request", "r");
        w.set("plan", JSON.readTree(PLAN));
        w.putNull("title");
        var items = w.putArray("items");
        for (int i = 0; i < statuses.length; i++) {
            items.addObject().put("id", "s" + (i + 1)).put("title", "T" + (i + 1)).put("brief", "")
                    .put("status", statuses[i]).putNull("gist").putArray("points");
        }
        page.setWriting(w);
    }

    private static PageRequests.EditWriting edit(List<String> skip, List<PageRequests.Rename> rename,
                                                 Boolean useTemplate, Boolean clear) {
        return new PageRequests.EditWriting(skip, rename, useTemplate, clear);
    }

    @Test
    void skipAndRenameChangeOnlyEmptyOrFailedItems() {
        withOutline("EMPTY", "FAILED", "READY");
        PageDto dto = service.editWriting(USER, page.getId(), edit(List.of("s1"),
                List.of(new PageRequests.Rename("s2", " New name ")), null, null));
        assertThat(dto.writing().path("items").get(0).path("status").asString()).isEqualTo("SKIPPED");
        assertThat(dto.writing().path("items").get(1).path("title").asString()).isEqualTo("New name");

        assertThatThrownBy(() -> service.editWriting(USER, page.getId(), edit(List.of("s3"), null, null, null)))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(details(e)).containsEntry("currentState", "READY"));
        assertThatThrownBy(() -> service.editWriting(USER, page.getId(),
                edit(null, List.of(new PageRequests.Rename("s1", "x")), null, null)))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(details(e)).containsEntry("currentState", "SKIPPED"));
        assertThatThrownBy(() -> service.editWriting(USER, page.getId(),
                edit(null, List.of(new PageRequests.Rename("s2", "x".repeat(121))), null, null)))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(400));
        assertThatThrownBy(() -> service.editWriting(USER, page.getId(), edit(List.of("s9"), null, null, null)))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(400));
    }

    @Test
    void useTemplateReplacesAnUnwrittenOutline() {
        withOutline("EMPTY", "FAILED");
        PageDto dto = service.editWriting(USER, page.getId(), edit(null, null, true, null));
        assertThat(dto.writing().path("title").asString()).isEqualTo("Rivers");
        assertThat(dto.writing().path("items")).hasSize(2);
        assertThat(dto.writing().path("items").get(1).path("points").get(0).asString()).isEqualTo("x");

        withOutline("READY", "EMPTY");
        assertThatThrownBy(() -> service.editWriting(USER, page.getId(), edit(null, null, true, null)))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(details(e)).containsEntry("currentState", "READY"));
    }

    @Test
    void clearRemovesTheWritingAndNoWritingIsNoPlan() {
        withOutline("READY");
        assertThat(service.editWriting(USER, page.getId(), edit(null, null, null, true)).writing()).isNull();
        assertThatThrownBy(() -> service.editWriting(USER, page.getId(), edit(List.of("s1"), null, null, null)))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(details(e)).containsEntry("currentState", "NO_PLAN"));
    }

    // ------------------------------------------------------------------ stop and delete

    @Test
    void stopCancelsTheOpenTurnThroughTheHarness() {
        UUID turnId = UUID.randomUUID();
        when(turns.findOpenByLockKey("page:" + page.getId())).thenReturn(List.of(turnId));
        pageAi.stop(USER, page.getId());
        verify(harness).cancel(eq(USER), eq(turnId), isNull());

        doThrow(new ApiException(HttpStatus.CONFLICT, "CONFLICT", "saving")).when(harness)
                .cancel(any(), any(), any());
        assertThat(pageAi.stop(USER, page.getId()).id()).isEqualTo(page.getId()); // FINALIZING: no error
        assertThatThrownBy(() -> pageAi.stop(UUID.randomUUID(), page.getId()))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(404));
    }

    @Test
    void deleteCancelsTheTurnFirstAndClearsTheKeptText() {
        UUID turnId = UUID.randomUUID();
        when(turns.findOpenByLockKey("page:" + page.getId())).thenReturn(List.of(turnId));
        pageAi.delete(USER, page.getId(), null);
        var order = inOrder(harness, turns, pages);
        order.verify(harness).cancel(USER, turnId, (CancelTurnRequest) null);
        order.verify(turns).clearPageText(page.getId());
        order.verify(pages).delete(page);
    }

    @Test
    void aStaleDeleteCancelsNothing() {
        page.setRevision(4);
        when(turns.findOpenByLockKey("page:" + page.getId())).thenReturn(List.of(UUID.randomUUID()));
        assertThatThrownBy(() -> pageAi.delete(USER, page.getId(), 3L))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(details(e)).containsEntry("currentState", "STALE"));
        verify(harness, never()).cancel(any(), any(), any());
        verify(pages, never()).delete(any());
    }

    // ------------------------------------------------------------------ limits

    @Test
    void limitsCarryTheModelsPageLimits() {
        when(ai.pagesLimits(any())).thenReturn(JSON.readTree("""
                {"available":true,"maxSections":8,"sectionWords":400,"partChars":{"EN":6000,"KM":3000},"maxParts":6,
                 "beforeChars":2000,"khmerEdits":false}"""));
        PageLimits l = pageAi.limits(USER, null);
        assertThat(l.maxPages()).isEqualTo(3);
        assertThat(l.ai().path("maxSections").asInt()).isEqualTo(8);
        assertThat(l.ai().has("available")).isFalse();
    }

    @Test
    void limitsAiIsNullWhenTheModelCannotWritePagesOrTheServiceIsDown() {
        when(ai.pagesLimits(any())).thenReturn(JSON.readTree("{\"available\":false}"));
        assertThat(pageAi.limits(USER, providerId).ai()).isNull();
        when(ai.pagesLimits(any())).thenThrow(new AiServiceException(HttpStatus.SERVICE_UNAVAILABLE,
                "AI_SERVICE_UNAVAILABLE", "down", true));
        assertThat(pageAi.limits(USER, providerId).ai()).isNull();
        when(providers.defaultProviderId(USER)).thenReturn(null);
        assertThat(pageAi.limits(USER, null).ai()).isNull();
    }

    // ------------------------------------------------------------------ chat link page

    @Test
    void aChatPageTakesTheTopicAndTheWriting() {
        when(pages.countByUserId(USER)).thenReturn(0L);
        when(pages.sumContentBytes(USER)).thenReturn(0L);
        when(versions.sumContentBytes(USER)).thenReturn(0L);
        UUID chatId = UUID.randomUUID();
        ArgumentCaptor<PageDoc> saved = ArgumentCaptor.forClass(PageDoc.class);
        service.createForChat(USER, chatId, JSON.readTree(PLAN), "an essay about rivers");
        verify(pages).saveAndFlush(saved.capture());
        PageDoc p = saved.getValue();
        assertThat(p.getOrigin()).isEqualTo(PageOrigin.CHAT);
        assertThat(p.getChatId()).isEqualTo(chatId);
        assertThat(p.getTitle()).isEqualTo("Rivers");
        assertThat(p.getTitleSource()).isEqualTo(PageTitleSource.DEFAULT);
        assertThat(p.getWriting().path("items")).isEmpty();
        verify(pages).lockUser(USER);

        when(pages.countByUserId(USER)).thenReturn(3L);
        assertThatThrownBy(() -> service.createForChat(USER, chatId, null, "x"))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getCode()).isEqualTo("QUOTA_EXCEEDED"));
    }
}
