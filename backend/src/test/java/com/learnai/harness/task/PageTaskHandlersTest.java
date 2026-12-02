package com.learnai.harness.task;

import com.learnai.config.PagesProperties;
import com.learnai.dto.request.HarnessTurnRequest;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.PageDoc;
import com.learnai.entity.PageProposal;
import com.learnai.entity.enums.PageOrigin;
import com.learnai.entity.enums.ProposalJoin;
import com.learnai.entity.enums.ProposalKind;
import com.learnai.entity.enums.ProposalStatus;
import com.learnai.entity.enums.Task;
import com.learnai.entity.enums.TurnStatus;
import com.learnai.exception.ApiException;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.MessageRepository;
import com.learnai.repository.PageDocRepository;
import com.learnai.repository.PageProposalRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** PAGE_OUTLINE and PAGE_SECTION (API_CONTRACT §6.13 "Turn tasks"). */
class PageTaskHandlersTest {

    private static final UUID USER = UUID.randomUUID();
    private static final PagesProperties LIMITS = new PagesProperties(256, 200, 30, 50, 10, 12);

    private final PageDocRepository pages = mock(PageDocRepository.class);
    private final PageProposalRepository proposals = mock(PageProposalRepository.class);
    private final MessageRepository messages = mock(MessageRepository.class);
    private final ChatRepository chats = mock(ChatRepository.class);
    private final PageTargets targets = new PageTargets(pages, proposals, messages, chats, LIMITS, JSON);
    private final PageOutlineTaskHandler outline = new PageOutlineTaskHandler(targets, pages, JSON);
    private final PageSectionTaskHandler section = new PageSectionTaskHandler(targets, pages, proposals, JSON);

    private PageDoc page;
    private final UUID group = UUID.randomUUID();

    private static JsonNode writing(boolean single, String... statuses) {
        ObjectNode w = JSON.createObjectNode().put("request", "an essay about rivers");
        w.putObject("plan").put("single", single).put("topic", "Rivers").putObject("template").put("title", "T")
                .putArray("sections");
        w.putNull("title");
        var items = w.putArray("items");
        for (int i = 0; i < statuses.length; i++) {
            items.addObject().put("id", "s" + (i + 1)).put("title", "Part " + (i + 1)).put("brief", "b")
                    .put("status", statuses[i]).putNull("gist").putArray("points");
        }
        return w;
    }

    @BeforeEach
    void setUp() {
        page = PageDoc.builder().id(UUID.randomUUID()).userId(USER).title("Rivers").content("Some text.")
                .contentBytes(10).origin(PageOrigin.CHAT).writing(writing(false)).build();
        when(pages.findByIdAndUserId(page.getId(), USER)).thenReturn(Optional.of(page));
        when(pages.findById(page.getId())).thenReturn(Optional.of(page));
        when(pages.findForUpdate(page.getId())).thenReturn(Optional.of(page));
        when(proposals.saveAndFlush(any())).thenAnswer(inv -> {
            PageProposal x = inv.getArgument(0);
            x.setId(UUID.randomUUID());
            return x;
        });
    }

    private HarnessTurnRequest request(Task task, Map<String, Object> taskInput) {
        return new HarnessTurnRequest(task, UUID.randomUUID(), null, null, null, null, null, null, null, null,
                new HarnessTurnRequest.Target("PAGE", page.getId()), taskInput);
    }

    private HarnessTurn turn(Task task, Map<String, Object> taskInput) {
        return HarnessTurn.builder().id(UUID.randomUUID()).userId(USER).task(task).targetType("PAGE")
                .targetId(page.getId()).model("llama3.2").request(JSON.valueToTree(request(task, taskInput))).build();
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> details(ApiException e) {
        return e.getDetails() instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
    }

    private static JsonNode response(String data) {
        return JSON.readTree("{\"status\":\"COMPLETED\",\"data\":" + data + "}");
    }

    private Map<String, Object> bySection(String id) {
        return Map.of("sectionId", id, "before", "", "groupId", group.toString());
    }

    // ------------------------------------------------------------------ shared target checks

    @Test
    void anotherPersonsPageIs404AndAFullPageIs413() {
        HarnessTurnRequest r = request(Task.PAGE_OUTLINE, Map.of());
        assertThatThrownBy(() -> outline.target(UUID.randomUUID(), r))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(404));
        page.setContentBytes(LIMITS.maxContentBytes() - 1000);
        assertThatThrownBy(() -> outline.target(USER, r)).isInstanceOfSatisfying(ApiException.class, e -> {
            assertThat(e.getStatus().value()).isEqualTo(413);
            assertThat(details(e)).containsEntry("maxBytes", LIMITS.maxContentBytes());
        });
    }

    @Test
    void theTargetMustBeAPage() {
        HarnessTurnRequest r = new HarnessTurnRequest(Task.PAGE_OUTLINE, UUID.randomUUID(), null, null, null, null,
                null, null, null, null, new HarnessTurnRequest.Target("CHAT", page.getId()), Map.of());
        assertThatThrownBy(() -> outline.target(USER, r))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(400));
    }

    // ------------------------------------------------------------------ PAGE_OUTLINE

    @Test
    void outlineNeedsAMultiSectionPlanWithNothingWritten() {
        var r = request(Task.PAGE_OUTLINE, Map.of());
        var t = outline.target(USER, r);
        assertThat(t.lockKey()).isEqualTo("page:" + page.getId());
        assertThat(t.type()).isEqualTo("PAGE");

        for (JsonNode w : new JsonNode[] {null, writing(true), writing(false, "READY", "EMPTY")}) {
            page.setWriting(w);
            assertThatThrownBy(() -> outline.target(USER, r)).isInstanceOfSatisfying(ApiException.class,
                    e -> assertThat(details(e)).containsEntry("currentState", "NO_PLAN"));
        }
    }

    @Test
    void outlineSetsTheTitleAndEmptyItems() {
        Object data = outline.apply(turn(Task.PAGE_OUTLINE, Map.of()), response("""
                {"title":"All about rivers","sections":[{"title":"Sources","brief":"Where rivers start","points":["springs"]},
                 {"title":"Deltas","brief":"Where they end","points":[]}]}"""));
        JsonNode w = page.getWriting();
        assertThat(w.path("title").asString()).isEqualTo("All about rivers");
        assertThat(w.path("items")).hasSize(2);
        assertThat(w.path("items").get(1).path("id").asString()).isEqualTo("s2");
        assertThat(w.path("items").get(0).path("status").asString()).isEqualTo("EMPTY");
        assertThat(w.path("items").get(0).path("points").get(0).asString()).isEqualTo("springs");
        assertThat(w.path("request").asString()).isEqualTo("an essay about rivers");
        assertThat(((PageOutlineTaskHandler.Data) data).pageId()).isEqualTo(page.getId());
        assertThat(page.getContent()).isEqualTo("Some text.");
        assertThat(page.getRevision()).isZero();
    }

    @Test
    void outlineIsDiscardedWhenThePageIsGoneOrTheWritingChanged() {
        HarnessTurn t = turn(Task.PAGE_OUTLINE, Map.of());
        page.setWriting(null);
        assertThatThrownBy(() -> outline.apply(t, response("{\"title\":\"x\",\"sections\":[]}")))
                .isInstanceOf(TaskHandler.Discard.class);
        when(pages.findForUpdate(page.getId())).thenReturn(Optional.empty());
        assertThatThrownBy(() -> outline.apply(t, response("{\"title\":\"x\",\"sections\":[]}")))
                .isInstanceOf(TaskHandler.Discard.class);
    }

    @Test
    void taskInputCarriesThePageAndCopesWithADeletedOne() {
        page.setContent("x".repeat(60_010));
        HarnessTurn t = turn(Task.PAGE_SECTION, bySection("s1"));
        JsonNode in = section.taskInput(t);
        assertThat(in.path("sectionId").asString()).isEqualTo("s1");
        assertThat(in.path("page").path("markdown").asString()).hasSize(60_000);
        assertThat(in.path("page").path("truncated").asBoolean()).isTrue();
        assertThat(in.path("page").path("plan").path("topic").asString()).isEqualTo("Rivers");
        assertThat(in.path("page").path("request").asString()).isEqualTo("an essay about rivers");

        when(pages.findById(page.getId())).thenReturn(Optional.empty());
        JsonNode gone = section.taskInput(t).path("page");
        assertThat(gone.path("id").asString()).isEqualTo(page.getId().toString());
        assertThat(gone.path("markdown").asString()).isEmpty();
        assertThat(gone.path("plan").isNull()).isTrue();
        assertThat(gone.path("items")).isEmpty();
    }

    // ------------------------------------------------------------------ PAGE_SECTION target

    @Test
    void aSectionMustBeEmptyOrFailed() {
        page.setWriting(writing(false, "EMPTY", "FAILED", "READY", "SKIPPED"));
        section.target(USER, request(Task.PAGE_SECTION, bySection("s1")));
        section.target(USER, request(Task.PAGE_SECTION, bySection("s2")));
        for (String id : new String[] {"s3", "s4"}) {
            assertThatThrownBy(() -> section.target(USER, request(Task.PAGE_SECTION, bySection(id))))
                    .isInstanceOfSatisfying(ApiException.class, e -> {
                        assertThat(e.getStatus().value()).isEqualTo(409);
                        assertThat(details(e).get("currentState")).isIn("READY", "SKIPPED");
                    });
        }
        assertThatThrownBy(() -> section.target(USER, request(Task.PAGE_SECTION, bySection("s9"))))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(details(e)).containsEntry("currentState", "NO_PLAN"));
    }

    @Test
    void anotherWaitingGroupOrTwelveProposalsIsReview() {
        page.setWriting(writing(false, "EMPTY"));
        var r = request(Task.PAGE_SECTION, bySection("s1"));
        when(proposals.existsByPageIdAndStatusAndGroupIdNot(page.getId(), ProposalStatus.PENDING, group))
                .thenReturn(true);
        assertThatThrownBy(() -> section.target(USER, r)).isInstanceOfSatisfying(ApiException.class,
                e -> assertThat(details(e)).containsEntry("currentState", "REVIEW"));
        when(proposals.existsByPageIdAndStatusAndGroupIdNot(page.getId(), ProposalStatus.PENDING, group))
                .thenReturn(false);
        when(proposals.countByPageIdAndGroupIdAndStatus(page.getId(), group, ProposalStatus.PENDING)).thenReturn(12L);
        assertThatThrownBy(() -> section.target(USER, r)).isInstanceOfSatisfying(ApiException.class,
                e -> assertThat(details(e)).containsEntry("currentState", "REVIEW"));
    }

    @Test
    void aNewSectionNeedsAboutAndACursorOrEndAnchor() {
        Map<String, Object> ok = Map.of("section", Map.of("about", "floods"), "anchor", Map.of("kind", "END"),
                "before", "", "groupId", group.toString());
        section.target(USER, request(Task.PAGE_SECTION, ok));
        for (Map<String, Object> bad : java.util.List.<Map<String, Object>>of(
                Map.of("section", Map.of("about", "floods"), "anchor", Map.of("kind", "RANGE"),
                        "groupId", group.toString()),
                Map.of("section", Map.of("title", "x"), "anchor", Map.of("kind", "END"), "groupId", group.toString()),
                Map.of("section", Map.of("about", "floods"), "anchor", Map.of("kind", "END")),
                Map.of("section", Map.of("about", "floods"), "anchor", Map.of("kind", "CURSOR", "prefix",
                        "p".repeat(65)), "groupId", group.toString()),
                Map.of("sectionId", "s1", "before", "b".repeat(2001), "groupId", group.toString()),
                Map.of("before", "", "groupId", group.toString()))) {
            assertThatThrownBy(() -> section.target(USER, request(Task.PAGE_SECTION, bad))).as(bad.toString())
                    .isInstanceOfSatisfying(ApiException.class,
                            e -> assertThat(e.getStatus().value()).isEqualTo(400));
        }
    }

    @Test
    void aMessageOfAnotherPersonIs404() {
        UUID messageId = UUID.randomUUID();
        when(messages.findById(messageId)).thenReturn(Optional.empty());
        Map<String, Object> in = Map.of("section", Map.of("about", "floods"), "anchor", Map.of("kind", "END"),
                "groupId", group.toString(), "messageId", messageId.toString());
        assertThatThrownBy(() -> section.target(USER, request(Task.PAGE_SECTION, in)))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(404));
    }

    // ------------------------------------------------------------------ PAGE_SECTION apply

    private static final String FRAGMENT = """
            {"text":"Rivers start in hills.","title":"Sources","gist":"Rivers start in hills.","words":4,
             "join":"BLOCK","truncated":false,"unchanged":false,"warnings":["SHORT"],"removedUrls":0}""";

    @Test
    void anOutlineSectionIsAutoAcceptedAndItsItemBecomesReady() {
        page.setWriting(writing(false, "EMPTY", "FAILED"));
        Object out = section.apply(turn(Task.PAGE_SECTION, bySection("s2")), response(FRAGMENT));

        ArgumentCaptor<PageProposal> saved = ArgumentCaptor.forClass(PageProposal.class);
        verify(proposals).saveAndFlush(saved.capture());
        PageProposal x = saved.getValue();
        assertThat(x.getKind()).isEqualTo(ProposalKind.SECTION);
        assertThat(x.isAutoAccept()).isTrue();
        assertThat(x.getAnchor().path("kind").asString()).isEqualTo("END");
        assertThat(x.getSectionId()).isEqualTo("s2");
        assertThat(x.getGroupId()).isEqualTo(group);
        assertThat(x.getTitle()).isEqualTo("Sources");
        assertThat(x.getJoinMode()).isEqualTo(ProposalJoin.BLOCK);
        assertThat(x.getWarnings().get(0).asString()).isEqualTo("SHORT");
        assertThat(x.getModel()).isEqualTo("llama3.2");
        JsonNode item = page.getWriting().path("items").get(1);
        assertThat(item.path("status").asString()).isEqualTo("READY");
        assertThat(item.path("gist").asString()).isEqualTo("Rivers start in hills.");
        var data = (PageSectionTaskHandler.Data) out;
        assertThat(data.unchanged()).isFalse();
        assertThat(data.proposal().autoAccept()).isTrue();
        assertThat(data.writing().path("items").get(1).path("status").asString()).isEqualTo("READY");
        assertThat(page.getContent()).isEqualTo("Some text.");
        assertThat(page.getTitle()).isEqualTo("Rivers");
    }

    @Test
    void aNewSectionKeepsItsAnchorAndWaitsForReview() {
        Map<String, Object> in = Map.of("section", Map.of("about", "floods"),
                "anchor", Map.of("kind", "CURSOR", "prefix", "abc", "suffix", ""), "before", "",
                "groupId", group.toString());
        section.apply(turn(Task.PAGE_SECTION, in), response(FRAGMENT.replace("BLOCK", "INLINE")));
        ArgumentCaptor<PageProposal> saved = ArgumentCaptor.forClass(PageProposal.class);
        verify(proposals).saveAndFlush(saved.capture());
        assertThat(saved.getValue().isAutoAccept()).isFalse();
        assertThat(saved.getValue().getAnchor().path("prefix").asString()).isEqualTo("abc");
        assertThat(saved.getValue().getJoinMode()).isEqualTo(ProposalJoin.INLINE);
        assertThat(saved.getValue().getSectionId()).isNull();
    }

    @Test
    void sectionResultsAreDiscardedWhenThePageOrTheReviewChanged() {
        page.setWriting(writing(false, "EMPTY"));
        HarnessTurn t = turn(Task.PAGE_SECTION, bySection("s1"));
        when(proposals.existsByPageIdAndStatusAndGroupIdNot(page.getId(), ProposalStatus.PENDING, group))
                .thenReturn(true);
        assertThatThrownBy(() -> section.apply(t, response(FRAGMENT))).isInstanceOf(TaskHandler.Discard.class);
        when(proposals.existsByPageIdAndStatusAndGroupIdNot(page.getId(), ProposalStatus.PENDING, group))
                .thenReturn(false);
        page.setWriting(writing(false, "SKIPPED"));
        assertThatThrownBy(() -> section.apply(t, response(FRAGMENT))).isInstanceOf(TaskHandler.Discard.class);
        when(pages.findForUpdate(page.getId())).thenReturn(Optional.empty());
        assertThatThrownBy(() -> section.apply(t, response(FRAGMENT))).isInstanceOf(TaskHandler.Discard.class);
        verify(proposals, never()).saveAndFlush(any());
    }

    // ------------------------------------------------------------------ PAGE_SECTION terminal

    @Test
    void failedOrBlockedMarksTheItemFailedCancelledAndExpiredLeaveItEmpty() {
        HarnessTurn t = turn(Task.PAGE_SECTION, bySection("s1"));
        for (TurnStatus s : new TurnStatus[] {TurnStatus.CANCELLED, TurnStatus.EXPIRED}) {
            page.setWriting(writing(false, "EMPTY"));
            section.onTerminal(t, s);
            assertThat(page.getWriting().path("items").get(0).path("status").asString()).as(s.name())
                    .isEqualTo("EMPTY");
        }
        for (TurnStatus s : new TurnStatus[] {TurnStatus.FAILED, TurnStatus.BLOCKED}) {
            page.setWriting(writing(false, "EMPTY"));
            section.onTerminal(t, s);
            assertThat(page.getWriting().path("items").get(0).path("status").asString()).as(s.name())
                    .isEqualTo("FAILED");
        }
        page.setWriting(writing(false, "READY"));
        section.onTerminal(t, TurnStatus.FAILED);
        assertThat(page.getWriting().path("items").get(0).path("status").asString()).isEqualTo("READY");
    }

    @Test
    void aNewSectionThatFailsChangesNoItem() {
        page.setWriting(writing(false, "EMPTY"));
        section.onTerminal(turn(Task.PAGE_SECTION, Map.of("section", Map.of("about", "x"), "anchor",
                Map.of("kind", "END"), "groupId", group.toString())), TurnStatus.FAILED);
        verify(pages, never()).save(eq(page));
    }
}
