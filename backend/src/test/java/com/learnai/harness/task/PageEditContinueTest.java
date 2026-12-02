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
import com.learnai.exception.ApiException;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.MessageRepository;
import com.learnai.repository.PageDocRepository;
import com.learnai.repository.PageProposalRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.JsonNode;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** PAGE_EDIT and PAGE_CONTINUE (API_CONTRACT §6.13 "Turn tasks"). */
class PageEditContinueTest {

    private static final UUID USER = UUID.randomUUID();
    private static final PagesProperties LIMITS = new PagesProperties(256, 200, 30, 50, 10, 12);

    private final PageDocRepository pages = mock(PageDocRepository.class);
    private final PageProposalRepository proposals = mock(PageProposalRepository.class);
    private final MessageRepository messages = mock(MessageRepository.class);
    private final PageTargets targets = new PageTargets(pages, proposals, messages, mock(ChatRepository.class),
            LIMITS, JSON);
    private final PageEditTaskHandler edit = new PageEditTaskHandler(targets);
    private final PageContinueTaskHandler cont = new PageContinueTaskHandler(targets);
    private final UUID group = UUID.randomUUID();
    private PageDoc page;

    @BeforeEach
    void setUp() {
        page = PageDoc.builder().id(UUID.randomUUID()).userId(USER).title("Rivers").content("Rivers are long.")
                .contentBytes(16).revision(7).origin(PageOrigin.BLANK).build();
        when(pages.findByIdAndUserId(page.getId(), USER)).thenReturn(Optional.of(page));
        when(pages.findById(page.getId())).thenReturn(Optional.of(page));
        when(pages.findForUpdate(page.getId())).thenReturn(Optional.of(page));
        when(proposals.saveAndFlush(any())).thenAnswer(inv -> {
            PageProposal x = inv.getArgument(0);
            x.setId(UUID.randomUUID());
            return x;
        });
    }

    private Map<String, Object> editInput() {
        Map<String, Object> in = new HashMap<>();
        in.put("op", "SHORTEN");
        in.put("text", "Rivers are long.");
        in.put("before", "");
        in.put("after", "");
        in.put("anchor", Map.of("kind", "RANGE", "quote", "Rivers are long.", "prefix", "", "suffix", "",
                "inline", false));
        in.put("groupId", group.toString());
        return in;
    }

    private Map<String, Object> continueInput() {
        Map<String, Object> in = new HashMap<>();
        in.put("before", "Rivers are long.");
        in.put("anchor", Map.of("kind", "END"));
        in.put("groupId", group.toString());
        return in;
    }

    private HarnessTurnRequest request(Task task, Map<String, Object> in) {
        return new HarnessTurnRequest(task, UUID.randomUUID(), null, null, null, null, null, null, null, null,
                new HarnessTurnRequest.Target("PAGE", page.getId()), in);
    }

    private HarnessTurn turn(Task task, Map<String, Object> in) {
        return HarnessTurn.builder().id(UUID.randomUUID()).userId(USER).task(task).targetType("PAGE")
                .targetId(page.getId()).model("qwen3.5:2b").request(JSON.valueToTree(request(task, in))).build();
    }

    private static JsonNode fragment(boolean unchanged, String join) {
        return JSON.readTree("""
                {"status":"COMPLETED","data":{"text":"Rivers are long.","title":null,"gist":null,"words":3,
                 "join":"%s","truncated":false,"unchanged":%s,"warnings":["CHANGED_A_LOT"],"removedUrls":0}}"""
                .formatted(join, unchanged));
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> details(ApiException e) {
        return e.getDetails() instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
    }

    private void expect400(Task task, Map<String, Object> in) {
        TaskHandler h = task == Task.PAGE_EDIT ? edit : cont;
        assertThatThrownBy(() -> h.target(USER, request(task, in))).as(in.toString())
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(400));
    }

    // ------------------------------------------------------------------ PAGE_EDIT target

    @Test
    void aValidEditTakesThePageLock() {
        var t = edit.target(USER, request(Task.PAGE_EDIT, editInput()));
        assertThat(t.lockKey()).isEqualTo("page:" + page.getId());
        Map<String, Object> custom = editInput();
        custom.put("op", "CUSTOM");
        custom.put("instruction", "Make it rhyme");
        custom.put("part", Map.of("index", 2, "total", 3));
        edit.target(USER, request(Task.PAGE_EDIT, custom));
        Map<String, Object> tone = editInput();
        tone.put("op", "TONE");
        tone.put("tone", "FRIENDLY");
        edit.target(USER, request(Task.PAGE_EDIT, tone));
    }

    @Test
    void editShapesAndLengthsAreChecked() {
        List<java.util.function.Consumer<Map<String, Object>>> breaks = List.of(
                in -> in.put("op", "REWRITE"),
                in -> in.remove("op"),
                in -> in.put("op", "CUSTOM"), // no instruction
                in -> in.put("op", "TONE"), // no tone
                in -> in.put("tone", "ANGRY"),
                in -> in.put("instruction", "x".repeat(501)),
                in -> in.put("text", ""),
                in -> in.put("text", "x".repeat(6001)),
                in -> in.put("before", "x".repeat(401)),
                in -> in.put("after", "x".repeat(301)),
                in -> in.put("anchor", Map.of("kind", "END")),
                in -> in.put("anchor", Map.of("kind", "RANGE", "quote", "")),
                in -> in.put("anchor", Map.of("kind", "RANGE", "quote", "q", "prefix", "p".repeat(65))),
                in -> in.put("anchor", Map.of("kind", "RANGE", "quote", "q", "inline", "yes")),
                in -> in.remove("anchor"),
                in -> in.put("part", Map.of("index", 0, "total", 3)),
                in -> in.put("part", Map.of("index", 4, "total", 3)),
                in -> in.put("part", Map.of("index", 1, "total", 13)),
                in -> in.remove("groupId"),
                in -> in.put("groupId", "not-an-id"));
        for (var b : breaks) {
            Map<String, Object> in = editInput();
            b.accept(in);
            expect400(Task.PAGE_EDIT, in);
        }
    }

    @Test
    void editChecksR3TheSizeAndTheMessage() {
        when(proposals.existsByPageIdAndStatusAndGroupIdNot(page.getId(), ProposalStatus.PENDING, group))
                .thenReturn(true);
        assertThatThrownBy(() -> edit.target(USER, request(Task.PAGE_EDIT, editInput())))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(details(e)).containsEntry("currentState", "REVIEW"));
        when(proposals.existsByPageIdAndStatusAndGroupIdNot(page.getId(), ProposalStatus.PENDING, group))
                .thenReturn(false);

        page.setContentBytes(LIMITS.maxContentBytes());
        assertThatThrownBy(() -> edit.target(USER, request(Task.PAGE_EDIT, editInput())))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(413));
        page.setContentBytes(16);

        Map<String, Object> in = editInput();
        UUID messageId = UUID.randomUUID();
        when(messages.findById(messageId)).thenReturn(Optional.empty());
        in.put("messageId", messageId.toString());
        assertThatThrownBy(() -> edit.target(USER, request(Task.PAGE_EDIT, in)))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(404));
        assertThatThrownBy(() -> edit.target(UUID.randomUUID(), request(Task.PAGE_EDIT, editInput())))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getStatus().value()).isEqualTo(404));
    }

    // ------------------------------------------------------------------ PAGE_EDIT apply

    @Test
    void anEditBecomesAPendingProposalAndNeverTouchesThePage() {
        Map<String, Object> in = editInput();
        in.put("op", "TONE");
        in.put("tone", "FORMAL");
        in.put("part", Map.of("index", 2, "total", 3));
        var data = (PageTargets.Proposed) edit.apply(turn(Task.PAGE_EDIT, in), fragment(false, "INLINE"));

        ArgumentCaptor<PageProposal> saved = ArgumentCaptor.forClass(PageProposal.class);
        verify(proposals).saveAndFlush(saved.capture());
        PageProposal x = saved.getValue();
        assertThat(x.getKind()).isEqualTo(ProposalKind.EDIT);
        assertThat(x.getOp()).isEqualTo("TONE");
        assertThat(x.getTone()).isEqualTo("FORMAL");
        assertThat(x.getAnchor().path("kind").asString()).isEqualTo("RANGE");
        assertThat(x.getPartIndex()).isEqualTo((short) 2);
        assertThat(x.getPartTotal()).isEqualTo((short) 3);
        assertThat(x.getJoinMode()).isEqualTo(ProposalJoin.INLINE);
        assertThat(x.isAutoAccept()).isFalse();
        assertThat(x.getStatus()).isEqualTo(ProposalStatus.PENDING);
        assertThat(x.getWarnings().get(0).asString()).isEqualTo("CHANGED_A_LOT");
        assertThat(x.getModel()).isEqualTo("qwen3.5:2b");
        assertThat(x.getGroupId()).isEqualTo(group);
        assertThat(data.unchanged()).isFalse();
        assertThat(data.proposal().kind()).isEqualTo(ProposalKind.EDIT);
        assertThat(page.getRevision()).isEqualTo(7);
        assertThat(page.getContent()).isEqualTo("Rivers are long.");
        assertThat(page.getTitle()).isEqualTo("Rivers");
        verify(pages, never()).save(any());
    }

    @Test
    void anUnchangedEditStoresNothing() {
        var data = (PageTargets.Proposed) edit.apply(turn(Task.PAGE_EDIT, editInput()), fragment(true, "BLOCK"));
        assertThat(data.proposal()).isNull();
        assertThat(data.unchanged()).isTrue();
        assertThat(data.pageId()).isEqualTo(page.getId());
        verify(proposals, never()).saveAndFlush(any());
    }

    @Test
    void anEditIsDiscardedWhenThePageIsGoneOrAnotherGroupRaced() {
        HarnessTurn t = turn(Task.PAGE_EDIT, editInput());
        when(proposals.existsByPageIdAndStatusAndGroupIdNot(page.getId(), ProposalStatus.PENDING, group))
                .thenReturn(true);
        assertThatThrownBy(() -> edit.apply(t, fragment(false, "BLOCK"))).isInstanceOf(TaskHandler.Discard.class);
        when(pages.findForUpdate(page.getId())).thenReturn(Optional.empty());
        assertThatThrownBy(() -> edit.apply(t, fragment(false, "BLOCK"))).isInstanceOf(TaskHandler.Discard.class);
        verify(proposals, never()).saveAndFlush(any());
    }

    @Test
    void editTaskInputCarriesThePage() {
        JsonNode in = edit.taskInput(turn(Task.PAGE_EDIT, editInput()));
        assertThat(in.path("op").asString()).isEqualTo("SHORTEN");
        assertThat(in.path("page").path("markdown").asString()).isEqualTo("Rivers are long.");
        assertThat(in.path("page").path("title").asString()).isEqualTo("Rivers");
    }

    // ------------------------------------------------------------------ PAGE_CONTINUE

    @Test
    void continueShapesAreChecked() {
        cont.target(USER, request(Task.PAGE_CONTINUE, continueInput()));
        Map<String, Object> cursor = continueInput();
        cursor.put("anchor", Map.of("kind", "CURSOR", "prefix", "long.", "suffix", ""));
        cursor.put("nextHeading", "Deltas");
        cont.target(USER, request(Task.PAGE_CONTINUE, cursor));
        List<java.util.function.Consumer<Map<String, Object>>> breaks = List.of(
                in -> in.put("before", ""),
                in -> in.put("before", "x".repeat(2001)),
                in -> in.put("anchor", Map.of("kind", "RANGE", "quote", "q")),
                in -> in.remove("anchor"),
                in -> in.remove("groupId"));
        for (var b : breaks) {
            Map<String, Object> in = continueInput();
            b.accept(in);
            expect400(Task.PAGE_CONTINUE, in);
        }
    }

    @Test
    void aContinuationIsAPendingContinueProposal() {
        var data = (PageTargets.Proposed) cont.apply(turn(Task.PAGE_CONTINUE, continueInput()), fragment(false, "BLOCK"));
        ArgumentCaptor<PageProposal> saved = ArgumentCaptor.forClass(PageProposal.class);
        verify(proposals).saveAndFlush(saved.capture());
        assertThat(saved.getValue().getKind()).isEqualTo(ProposalKind.CONTINUE);
        assertThat(saved.getValue().getOp()).isNull();
        assertThat(saved.getValue().getAnchor().path("kind").asString()).isEqualTo("END");
        assertThat(saved.getValue().getPartIndex()).isNull();
        assertThat(saved.getValue().isAutoAccept()).isFalse();
        assertThat(data.proposal().kind()).isEqualTo(ProposalKind.CONTINUE);
        assertThat(page.getContent()).isEqualTo("Rivers are long.");
    }
}
