package com.learnai.harness;

import com.learnai.client.AiEvent;
import com.learnai.client.AiServiceClient;
import com.learnai.dto.response.MessageDto;
import com.learnai.dto.response.TurnResult;
import com.learnai.entity.Chat;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.Message;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.PageDoc;
import com.learnai.entity.UserSettings;
import com.learnai.entity.enums.GenerationSide;
import com.learnai.entity.enums.GuardProfile;
import com.learnai.entity.enums.MessageRole;
import com.learnai.entity.enums.MessageStatus;
import com.learnai.entity.enums.ProviderKind;
import com.learnai.entity.enums.Tab;
import com.learnai.entity.enums.Task;
import com.learnai.entity.enums.TurnStatus;
import com.learnai.exception.ApiException;
import com.learnai.harness.task.TaskHandlers;
import com.learnai.mapper.MessageMapper;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.repository.MessageRepository;
import com.learnai.repository.PageDocRepository;
import com.learnai.service.PageService;
import com.learnai.service.ProviderService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import reactor.core.publisher.Flux;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.props;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** §6.13 "Chat link": the `pages` block of the prepare request and the prepare `page` event of a MESSAGE turn. */
class PageChatLinkTest {

    private static final UUID USER = UUID.randomUUID();

    private final HarnessTurnRepository turns = mock(HarnessTurnRepository.class);
    private final ChatRepository chats = mock(ChatRepository.class);
    private final MessageRepository messages = mock(MessageRepository.class);
    private final TurnStore store = mock(TurnStore.class);
    private final TurnContext ctx = mock(TurnContext.class);
    private final ProviderService providers = mock(ProviderService.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final PageService pageService = mock(PageService.class);
    private final PageDocRepository pages = mock(PageDocRepository.class);
    private final TurnOutcomeService outcomes = mock(TurnOutcomeService.class);
    private final PageLink link = new PageLink(pages, pageService, JSON);

    private final Chat chat = Chat.builder().id(UUID.randomUUID()).userId(USER).tab(Tab.CHAT).build();
    private final Message user = Message.builder().id(UUID.randomUUID()).chatId(chat.getId()).role(MessageRole.USER)
            .content("write an essay about rivers").build();
    private final MessageDto saved = mock(MessageDto.class);
    private HarnessTurn t;
    private TurnRegistry.Handle h;
    private TurnStore.MessageResult result;

    @BeforeEach
    void setUp() {
        t = HarnessTurn.builder().id(UUID.randomUUID()).userId(USER).chatId(chat.getId()).providerId(UUID.randomUUID())
                .providerKind(ProviderKind.HOST).model("llama3.2").task(Task.MESSAGE)
                .generation(GenerationSide.SERVER).status(TurnStatus.PREPARING).userMessageId(user.getId())
                .request(JSON.createObjectNode()).expiresAt(Instant.now().plusSeconds(600)).build();
        when(turns.findById(t.getId())).thenReturn(Optional.of(t));
        when(chats.findById(chat.getId())).thenReturn(Optional.of(chat));
        when(messages.findById(user.getId())).thenReturn(Optional.of(user));
        when(providers.loadFresh(USER, t.getProviderId())).thenReturn(ModelProvider.builder().id(t.getProviderId())
                .userId(USER).kind(ProviderKind.HOST).model("llama3.2").build());
        when(ctx.user(any())).thenReturn(JSON.createObjectNode());
        when(ctx.provider(any())).thenReturn(JSON.createObjectNode());
        when(ctx.disabledRules(any())).thenReturn(JSON.createArrayNode());
        when(ctx.settings(USER)).thenReturn(new UserSettings());
        when(ctx.guardProfile(any(), any())).thenReturn(GuardProfile.STANDARD);
        when(store.fail(eq(t.getId()), anyString(), any(TurnStatus[].class))).thenReturn(true);
        when(store.applyMessage(eq(t.getId()), any(), eq(TurnStatus.COMPLETED), any(JsonNode.class),
                any(Function.class))).thenAnswer(inv -> {
                    Function<HarnessTurn, TurnStore.MessageResult> f = inv.getArgument(4);
                    result = f.apply(t);
                    return saved;
                });
        h = new TurnRegistry.Handle();
        h.writer = mock(SseWriter.class);
        when(h.writer.isOpen()).thenReturn(true);
    }

    private TurnRunner runner() {
        HistoryBuilder history = mock(HistoryBuilder.class);
        when(history.build(any(), any())).thenReturn(new HistoryBuilder.History(List.of(), null));
        return new TurnRunner(turns, chats, messages, store, mock(TurnFinalizer.class), outcomes, new TurnRegistry(),
                ctx, history, providers, ai, mock(MessageMapper.class), JSON, props(), mock(TaskHandlers.class),
                link, pageService);
    }

    private void prepareEnds(String event, String data) {
        when(ai.prepare(any())).thenReturn(Flux.just(new AiEvent(event, JSON.readTree(data))));
    }

    private void editMode(UUID pageId) {
        ((ObjectNode) t.getRequest()).putObject("page").put("mode", "EDIT").put("pageId", pageId.toString())
                .put("hasSelection", true).put("cursorSection", 2);
    }

    private JsonNode prepareRequest() {
        ArgumentCaptor<JsonNode> req = ArgumentCaptor.forClass(JsonNode.class);
        verify(ai).prepare(req.capture());
        return req.getValue();
    }

    private static final String CREATE = """
            {"action":"CREATE","request":"write an essay about rivers",
             "plan":{"kind":"ESSAY","single":false,"topic":"Rivers","sections":{"min":3,"max":5}},
             "content":"I started a page for you.","originalContent":null,"translations":null,"suggestions":[],
             "context":{"inputGuard":{"action":"ALLOW"}},"guardEvents":[]}""";

    // ------------------------------------------------------------------ pages block

    @Test
    void aChatTurnSendsAutoAndWhetherAPageFits() {
        when(pageService.canCreate(USER)).thenReturn(true);
        prepareEnds("error", "{\"code\":\"X\",\"message\":\"stop\",\"retryable\":true}");
        runner().run(t.getId(), h);
        JsonNode pagesBlock = prepareRequest().path("pages");
        assertThat(pagesBlock.path("mode").asString()).isEqualTo("AUTO");
        assertThat(pagesBlock.path("canCreate").asBoolean()).isTrue();
        assertThat(pagesBlock.path("open").isNull()).isTrue();
    }

    @Test
    void editModeSendsTheOpenPageCutTo60000Characters() {
        PageDoc page = PageDoc.builder().id(UUID.randomUUID()).userId(USER).title("Rivers")
                .content("ក".repeat(60_001)).build();
        when(pages.findByIdAndUserId(page.getId(), USER)).thenReturn(Optional.of(page));
        editMode(page.getId());
        JsonNode b = link.prepareBlock(t, chat);
        assertThat(b.path("mode").asString()).isEqualTo("EDIT");
        JsonNode open = b.path("open");
        assertThat(open.path("id").asString()).isEqualTo(page.getId().toString());
        assertThat(open.path("markdown").asString().codePointCount(0, open.path("markdown").asString().length()))
                .isEqualTo(60_000);
        assertThat(open.path("truncated").asBoolean()).isTrue();
        assertThat(open.path("hasSelection").asBoolean()).isTrue();
        assertThat(open.path("cursorSection").asInt()).isEqualTo(2);
        assertThat(open.get("section").isNull()).isTrue();

        // A "which part?" chip: the picked section goes to prepare as is.
        ((ObjectNode) t.getRequest().path("page")).put("section", 0);
        assertThat(link.prepareBlock(t, chat).path("open").path("section").asInt()).isEqualTo(0);
    }

    @Test
    void aDocumentsChatOrADeletedPageNeverOpensAPage() {
        Chat docs = Chat.builder().id(UUID.randomUUID()).userId(USER).tab(Tab.DOCS).build();
        JsonNode b = link.prepareBlock(t, docs);
        assertThat(b.path("mode").asString()).isEqualTo("NEVER");
        assertThat(b.path("canCreate").asBoolean()).isFalse();

        editMode(UUID.randomUUID()); // not found
        JsonNode gone = link.prepareBlock(t, chat);
        assertThat(gone.path("mode").asString()).isEqualTo("NEVER");
        assertThat(gone.path("open").isNull()).isTrue();
    }

    // ------------------------------------------------------------------ the page event

    @Test
    void createMakesThePageAndTheMessageTogether() {
        UUID pageId = UUID.randomUUID();
        when(pageService.canCreate(USER)).thenReturn(true);
        when(pageService.createForChat(eq(USER), eq(chat.getId()), any(), eq("write an essay about rivers")))
                .thenReturn(pageId);
        prepareEnds("page", CREATE);

        runner().run(t.getId(), h);

        assertThat(result.status()).isEqualTo(MessageStatus.COMPLETE);
        assertThat(result.content()).isEqualTo("I started a page for you.");
        assertThat(result.page().path("pageId").asString()).isEqualTo(pageId.toString());
        assertThat(result.page().path("action").asString()).isEqualTo("CREATE");
        assertThat(result.grounding().path("level").asString()).isEqualTo("NOT_APPLICABLE");
        ArgumentCaptor<Object> done = ArgumentCaptor.forClass(Object.class);
        verify(h.writer).finish(eq("done"), done.capture());
        TurnResult r = (TurnResult) done.getValue();
        assertThat(r.status()).isEqualTo(TurnStatus.COMPLETED);
        assertThat(r.message()).isSameAs(saved);
        verify(outcomes).saveGuardEvents(eq(t.getId()), any());
    }

    @Test
    void createWithAFullAccountFailsTheTurnAsRetryable() {
        when(pageService.canCreate(USER)).thenReturn(false);
        prepareEnds("page", CREATE);

        runner().run(t.getId(), h);

        verify(store).fail(eq(t.getId()), eq("QUOTA_EXCEEDED"), any(TurnStatus[].class));
        verify(store, never()).applyMessage(any(), any(), any(), any(JsonNode.class), any(Function.class));
        ArgumentCaptor<Object> err = ArgumentCaptor.forClass(Object.class);
        verify(h.writer).finish(eq("error"), err.capture());
        assertThat(((Map<?, ?>) err.getValue()).get("retryable")).isEqualTo(true);
    }

    @Test
    void aRaceThatFillsTheAccountRollsBackAndFails() {
        when(pageService.canCreate(USER)).thenReturn(true);
        when(pageService.createForChat(any(), any(), any(), any())).thenThrow(new ApiException(
                HttpStatus.TOO_MANY_REQUESTS, "QUOTA_EXCEEDED", "full", Map.of("quota", "pages", "limit", 200)));
        prepareEnds("page", CREATE);

        runner().run(t.getId(), h);

        verify(store).fail(eq(t.getId()), eq("QUOTA_EXCEEDED"), any(TurnStatus[].class));
        verify(h.writer).finish(eq("error"), any());
    }

    @Test
    void instructAddsANewGroupAndTheEditedPage() {
        UUID pageId = UUID.randomUUID();
        editMode(pageId);
        prepareEnds("page", """
                {"action":"INSTRUCT","instruction":{"op":"SHORTEN","text":"Shortening section 2.",
                 "target":{"scope":"SECTION","sectionIndex":2},"runs":"PAGE_EDIT"},
                 "content":"I'll shorten section 2.","suggestions":[],"context":{},"guardEvents":[]}""");

        runner().run(t.getId(), h);

        assertThat(result.page().path("pageId").asString()).isEqualTo(pageId.toString());
        assertThat(result.page().path("action").asString()).isEqualTo("INSTRUCT");
        assertThat(result.page().path("instruction").path("op").asString()).isEqualTo("SHORTEN");
        assertThat(UUID.fromString(result.page().path("groupId").asString())).isNotNull();
        verify(pageService, never()).createForChat(any(), any(), any(), any());
    }

    @Test
    void askTargetCarriesNoGroup() {
        prepareEnds("page", """
                {"action":"ASK_TARGET","content":"Which part?","suggestions":[],"context":{},"guardEvents":[]}""");

        runner().run(t.getId(), h);

        assertThat(result.page().path("pageId").isNull()).isTrue();
        assertThat(result.page().path("action").asString()).isEqualTo("ASK_TARGET");
        assertThat(result.page().has("groupId")).isFalse();
    }

    @Test
    void aPageEventOnATaskTurnFails() {
        t.setTask(Task.TITLE);
        TaskHandlers handlers = mock(TaskHandlers.class);
        var title = mock(com.learnai.harness.task.TaskHandler.class);
        when(title.taskInput(any())).thenReturn(JSON.createObjectNode());
        when(handlers.get(Task.TITLE)).thenReturn(Optional.of(title));
        prepareEnds("page", CREATE);
        HistoryBuilder history = mock(HistoryBuilder.class);
        new TurnRunner(turns, chats, messages, store, mock(TurnFinalizer.class), outcomes, new TurnRegistry(), ctx,
                history, providers, ai, mock(MessageMapper.class), JSON, props(), handlers, link, pageService)
                .run(t.getId(), h);

        verify(store).fail(eq(t.getId()), eq("INTERNAL_ERROR"), any(TurnStatus[].class));
        verify(pageService, never()).createForChat(any(), any(), any(), any());
    }
}
