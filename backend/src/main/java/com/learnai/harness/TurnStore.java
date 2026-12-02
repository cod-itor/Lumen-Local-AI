package com.learnai.harness;

import com.learnai.dto.request.HarnessTurnRequest;
import com.learnai.dto.response.MessageDto;
import com.learnai.entity.Chat;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.Message;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.enums.GenerationSide;
import com.learnai.entity.enums.MessageRole;
import com.learnai.entity.enums.MessageStatus;
import com.learnai.entity.enums.ProviderKindSide;
import com.learnai.entity.enums.Task;
import com.learnai.entity.enums.TitleSource;
import com.learnai.entity.enums.TurnStatus;
import com.learnai.exception.ApiException;
import com.learnai.harness.task.TaskHandler;
import com.learnai.mapper.MessageMapper;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.repository.MessageRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Limit;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/** Every database change of a turn, each in its own transaction (BACKEND.md §7.1–7.6). */
@Component
@RequiredArgsConstructor
public class TurnStore {

    public static final int MAX_CONTENT = 4000;

    public record Created(UUID turnId, UUID userMessageId) {}

    /**
     * What the MESSAGE task handler saves (from finalize, or from a prepare-time blocked/abstained event).
     * `rulesOff`: the rule ids finalize reports off for this turn; null → prepare_context.rulesOff.
     * `page`: MessageMeta.page set by the prepare `page` event; null → derived from the request and the context.
     */
    public record MessageResult(String content, String originalContent, JsonNode translations, MessageStatus status,
                                JsonNode guard, JsonNode grounding, JsonNode suggestions, JsonNode stats,
                                String finishReason, JsonNode rulesOff, JsonNode page, UUID translatedFrom) {

        public MessageResult(String content, String originalContent, JsonNode translations, MessageStatus status,
                             JsonNode guard, JsonNode grounding, JsonNode suggestions, JsonNode stats,
                             String finishReason, JsonNode rulesOff, JsonNode page) {
            this(content, originalContent, translations, status, guard, grounding, suggestions, stats, finishReason,
                    rulesOff, page, null);
        }

        public MessageResult(String content, String originalContent, JsonNode translations, MessageStatus status,
                             JsonNode guard, JsonNode grounding, JsonNode suggestions, JsonNode stats,
                             String finishReason, JsonNode rulesOff) {
            this(content, originalContent, translations, status, guard, grounding, suggestions, stats, finishReason,
                    rulesOff, null);
        }
    }

    private final HarnessTurnRepository turns;
    private final ChatRepository chats;
    private final MessageRepository messages;
    private final MessageMapper mapper;
    private final ObjectMapper json;

    // ------------------------------------------------------------------ create (§7.2 step 5)

    @Transactional
    public Created createMessageTurn(UUID userId, HarnessTurnRequest r, ModelProvider p, Duration ttl,
                                     String outputLanguage) {
        if (r.chatId() == null) throw ApiException.validation("chatId", "chatId is required for MESSAGE.");
        int given = (r.content() != null ? 1 : 0) + (r.regenerateOf() != null ? 1 : 0) + (r.answerOf() != null ? 1 : 0);
        if (given != 1) {
            throw ApiException.validation("content", "Send exactly one of content, regenerateOf or answerOf.");
        }
        if (r.editOf() != null && r.content() == null) {
            throw ApiException.validation("editOf", "editOf requires content.");
        }
        Chat chat = chats.findByIdAndUserId(r.chatId(), userId).orElseThrow(() -> ApiException.notFound("chat"));
        Message user;
        if (r.content() != null) {
            String text = r.content().strip();
            if (text.isEmpty() || text.length() > MAX_CONTENT) {
                throw ApiException.validation("content", "Message must be 1–4000 characters.");
            }
            UUID parent;
            if (r.editOf() != null) {
                Message edited = messageOf(chat, r.editOf(), MessageRole.USER, "editOf");
                parent = edited.getParentId();
            } else if (r.parentId() != null) {
                parent = messages.findByIdAndChatId(r.parentId(), chat.getId())
                        .orElseThrow(() -> ApiException.validation("parentId", "Message is not part of this chat."))
                        .getId();
            } else {
                parent = chat.getActiveLeafId();
            }
            // Flushed so createdAt (set on INSERT) is in the `turn` event's userMessage.
            user = messages.saveAndFlush(Message.builder().chatId(chat.getId()).parentId(parent).role(MessageRole.USER)
                    .content(text).translations(json.createObjectNode())
                    .meta(userMeta(outputLanguage)).build());
            chat.setActiveLeafId(user.getId());
            chat.setLastMessagePreview(preview(text));
            chat.setUpdatedAt(Instant.now());
        } else if (r.regenerateOf() != null) {
            Message old = messageOf(chat, r.regenerateOf(), MessageRole.ASSISTANT, "regenerateOf");
            user = messages.findByIdAndChatId(old.getParentId(), chat.getId())
                    .filter(m -> m.getRole() == MessageRole.USER)
                    .orElseThrow(() -> ApiException.validation("regenerateOf", "The answer has no user message."));
        } else {
            user = messageOf(chat, r.answerOf(), MessageRole.USER, "answerOf");
            if (messages.existsByParentIdAndRole(user.getId(), MessageRole.ASSISTANT)) {
                throw ApiException.validation("answerOf", "This message already has an answer.");
            }
        }
        HarnessTurn t = HarnessTurn.builder()
                .userId(userId).chatId(chat.getId()).task(Task.MESSAGE).lockKey("chat:" + chat.getId())
                .providerId(p.getId()).providerKind(p.getKind()).model(p.getModel())
                .generation(ProviderKindSide.of(p.getKind())).status(TurnStatus.PREPARING)
                .userMessageId(user.getId()).request(json.valueToTree(r))
                .expiresAt(Instant.now().plus(ttl)).build();
        try {
            t = turns.saveAndFlush(t);
        } catch (DataIntegrityViolationException e) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "Another request for this item is still running.");
        }
        return new Created(t.getId(), user.getId());
    }

    /** Any task except MESSAGE: no user message; target and lock come from the task handler. */
    @Transactional
    public Created createTaskTurn(UUID userId, HarnessTurnRequest r, ModelProvider p, Duration ttl,
                                  TaskHandler.Target target) {
        HarnessTurn t = HarnessTurn.builder()
                .userId(userId).chatId(target.chatId()).task(r.task()).targetType(target.type())
                .targetId(target.id()).lockKey(target.lockKey())
                .providerId(p.getId()).providerKind(p.getKind()).model(p.getModel())
                .generation(ProviderKindSide.of(p.getKind())).status(TurnStatus.PREPARING)
                .request(json.valueToTree(r)).expiresAt(Instant.now().plus(ttl)).build();
        try {
            t = turns.saveAndFlush(t);
        } catch (DataIntegrityViolationException e) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "Another request for this item is still running.");
        }
        return new Created(t.getId(), null);
    }

    /**
     * Apply a non-MESSAGE result and end the turn COMPLETED, under the turn's row lock.
     * @return the handler's data (wrapped), or null when the turn was no longer FINALIZING
     */
    @Transactional
    public java.util.Optional<Object> applyTask(UUID turnId, TaskHandler handler, JsonNode finalizeResponse) {
        HarnessTurn t = turns.findForUpdate(turnId).orElseThrow();
        if (t.getStatus() != TurnStatus.FINALIZING) return null;
        Object data = handler.apply(t, finalizeResponse);
        t.setStatus(TurnStatus.COMPLETED);
        t.setCompletedAt(Instant.now());
        turns.save(t);
        return java.util.Optional.ofNullable(data);
    }

    private Message messageOf(Chat chat, UUID id, MessageRole role, String field) {
        return messages.findByIdAndChatId(id, chat.getId()).filter(m -> m.getRole() == role)
                .orElseThrow(() -> ApiException.validation(field, "Message is not part of this chat."));
    }

    private ObjectNode userMeta(String outputLanguage) {
        ObjectNode m = json.createObjectNode().put("task", "MESSAGE");
        m.putNull("pipeline");
        m.putNull("providerKind");
        m.putNull("model");
        m.put("outputLanguage", outputLanguage);
        m.putNull("inputLanguage");
        m.putArray("sources");
        m.putNull("grounding");
        m.putNull("guard");
        m.putArray("tools");
        m.putArray("suggestions");
        m.putNull("stats");
        m.putNull("finishReason");
        return m;
    }

    static String preview(String text) {
        String flat = text.replaceAll("\\s+", " ").strip();
        return flat.length() <= 120 ? flat : flat.substring(0, 120);
    }

    // ------------------------------------------------------------------ status changes

    @Transactional
    public boolean transition(UUID id, TurnStatus to, TurnStatus... from) {
        return turns.transition(id, names(from), to.name(), to.isTerminal()) == 1;
    }

    @Transactional
    public boolean fail(UUID id, String code, TurnStatus... from) {
        String c = code == null ? "INTERNAL_ERROR" : code.length() > 40 ? code.substring(0, 40) : code;
        return turns.fail(id, names(from), c) == 1;
    }

    @Transactional
    public void savePrepared(UUID id, JsonNode context, JsonNode preparedMessages) {
        // Row-locked like every other write here: an unlocked read followed by a full-row save could write a stale
        // status back over a cancel that committed in between, re-opening the turn and its chat lock.
        HarnessTurn t = turns.findForUpdate(id).orElseThrow();
        t.setPrepareContext(context);
        t.setPreparedMessages(preparedMessages);
        turns.save(t);
    }

    /** PREPARING → READY (CLIENT) with a fresh expiry. */
    @Transactional
    public boolean toReady(UUID id, Duration ttl) {
        HarnessTurn t = turns.findForUpdate(id).orElseThrow();
        if (t.getStatus() != TurnStatus.PREPARING) return false;
        t.setStatus(TurnStatus.READY);
        t.setExpiresAt(Instant.now().plus(ttl));
        turns.save(t);
        return true;
    }

    /** AWAITING_APPROVAL → PREPARING with the approved query stored in the request (BACKEND.md §7.8). */
    @Transactional
    public boolean approve(UUID id, String approvedQuery, Duration ttl) {
        HarnessTurn t = turns.findForUpdate(id).orElseThrow();
        if (t.getStatus() != TurnStatus.AWAITING_APPROVAL) return false;
        ObjectNode req = t.getRequest() instanceof ObjectNode o ? o.deepCopy() : json.createObjectNode();
        req.put("approvedQuery", approvedQuery);
        t.setRequest(req);
        t.setStatus(TurnStatus.PREPARING);
        t.setExpiresAt(Instant.now().plus(ttl));
        turns.save(t);
        return true;
    }

    /** FINALIZING → READY/GENERATING with attempt + 1 (HARNESS.md §8.5). */
    @Transactional
    public boolean retry(UUID id, int attempt, GenerationSide side, Duration ttl) {
        HarnessTurn t = turns.findForUpdate(id).orElseThrow();
        if (t.getStatus() != TurnStatus.FINALIZING) return false;
        t.setStatus(side == GenerationSide.SERVER ? TurnStatus.GENERATING : TurnStatus.READY);
        t.setAttempt((short) attempt);
        t.setExpiresAt(Instant.now().plus(ttl));
        turns.save(t);
        return true;
    }

    // ------------------------------------------------------------------ MESSAGE task handler (§7.6)

    /**
     * Save the assistant message and end the turn, all under the turn's row lock.
     * @return the saved message, or null when the turn was no longer in an expected status
     */
    @Transactional
    public MessageDto applyMessage(UUID turnId, Collection<TurnStatus> expected, TurnStatus terminal,
                                   MessageResult r, JsonNode contextOverride) {
        return applyMessage(turnId, expected, terminal, contextOverride, t -> r);
    }

    /**
     * The same, with the result made under the turn's row lock and in the same transaction: the prepare `page`
     * event creates its page there, so a turn cancelled in between leaves no page behind (API_CONTRACT §6.13).
     * An exception from {@code result} rolls everything back.
     */
    @Transactional
    public MessageDto applyMessage(UUID turnId, Collection<TurnStatus> expected, TurnStatus terminal,
                                   JsonNode contextOverride,
                                   java.util.function.Function<HarnessTurn, MessageResult> result) {
        HarnessTurn t = turns.findForUpdate(turnId).orElseThrow();
        if (!expected.contains(t.getStatus())) return null;
        MessageResult r = result.apply(t);
        JsonNode ctx = contextOverride != null ? contextOverride : t.getPrepareContext();
        if (contextOverride != null) t.setPrepareContext(contextOverride);
        Chat chat = chats.findForUpdate(t.getChatId()).orElseThrow();
        Message user = messages.findById(t.getUserMessageId()).orElseThrow();

        // Flushed so createdAt (set on INSERT) is in the MessageDto sent with `done` / `blocked` / `abstained`.
        Message a = messages.saveAndFlush(Message.builder().chatId(chat.getId()).parentId(user.getId())
                .role(MessageRole.ASSISTANT).content(r.content()).originalContent(r.originalContent())
                .translations(r.translations() == null || r.translations().isNull() ? json.createObjectNode()
                        : r.translations())
                .status(r.status()).meta(assistantMeta(t, ctx, r)).turnId(t.getId()).build());

        if (ctx != null && ctx.hasNonNull("modelInput") && user.getMeta() instanceof ObjectNode um) {
            String mi = ctx.get("modelInput").asString();
            if (!mi.equals(user.getContent())) user.setModelInput(mi);
            ObjectNode copy = um.deepCopy();
            copy.put("inputLanguage", ctx.path("inputLanguage").asString(null));
            user.setMeta(copy);
            messages.save(user);
        }
        chat.setActiveLeafId(a.getId());
        chat.setLastMessagePreview(preview(a.getContent()));
        chat.setUpdatedAt(Instant.now());
        if (chat.getTitleSource() == TitleSource.DEFAULT) {
            String title = autoTitle(chat.getId());
            if (title != null) {
                chat.setTitle(title);
                chat.setTitleSource(TitleSource.AUTO);
            }
        }
        chats.save(chat);

        t.setStatus(terminal);
        t.setResultMessageId(a.getId());
        t.setCompletedAt(Instant.now());
        turns.save(t);
        return mapper.toDto(a);
    }

    private JsonNode assistantMeta(HarnessTurn t, JsonNode ctx, MessageResult r) {
        ObjectNode m = json.createObjectNode().put("task", t.getTask().name());
        m.put("pipeline", ctx == null ? null : ctx.path("pipeline").asString(null));
        m.put("providerKind", t.getProviderKind().name());
        m.put("model", t.getModel());
        m.put("outputLanguage", ctx == null ? "EN" : ctx.path("outputLanguage").asString("EN"));
        m.putNull("inputLanguage");
        ArrayNode sources = m.putArray("sources");
        if (ctx != null) {
            for (JsonNode s : ctx.path("sources")) {
                ObjectNode copy = (ObjectNode) s.deepCopy();
                copy.remove(List.of("text", "chunkEmbeddingAvailable"));
                String snippet = copy.path("snippet").asString("");
                if (snippet.length() > 300) copy.put("snippet", snippet.substring(0, 300));
                sources.add(copy);
            }
        }
        m.set("grounding", r.grounding() == null ? json.nullNode() : r.grounding());
        m.set("guard", r.guard() == null ? json.nullNode() : r.guard());
        m.set("tools", ctx == null ? json.createArrayNode() : ctx.path("tools").isArray() ? ctx.get("tools")
                : json.createArrayNode());
        m.set("suggestions", r.suggestions() == null || r.suggestions().isNull() ? json.createArrayNode()
                : r.suggestions());
        m.set("stats", r.stats() == null ? json.nullNode() : stats(r.stats()));
        m.put("finishReason", r.finishReason());
        // "How this answer was made" (feature 06): how full the model's context was, from the prepare context.
        m.set("contextWindow", whole(ctx == null ? null : ctx.path("params").path("numCtx")));
        m.set("estimatedPromptTokens", whole(ctx == null ? null : ctx.path("metrics").path("estimatedPromptTokens")));
        ArrayNode off = rulesOff(r.rulesOff() != null && r.rulesOff().isArray() ? r.rulesOff()
                : ctx == null ? null : ctx.path("rulesOff"));
        if (!off.isEmpty()) m.set("rulesOff", off); // absent when every rule was on (API_CONTRACT MessageMeta)
        JsonNode page = r.page() != null ? r.page() : pageRef(t, ctx);
        if (page != null) m.set("page", page); // absent when the answer did nothing with pages
        // Whether the account's custom instructions were used and why (never their text); absent when none were set.
        JsonNode ci = ctx == null ? null : ctx.path("customInstructions");
        if (ci != null && ci.isObject() && !"NONE".equals(ci.path("reason").asString(""))) {
            m.set("customInstructions", ci.deepCopy());
        }
        // "in khmer" / "in english" on an earlier answer: the message it translates; absent otherwise.
        if (r.translatedFrom() != null) m.put("translatedFrom", r.translatedFrom().toString());
        return m;
    }

    private JsonNode whole(JsonNode n) {
        return n != null && n.isNumber() && n.asInt() > 0 ? json.getNodeFactory().numberNode(n.asInt()) : json.nullNode();
    }

    /**
     * MessageMeta.page of a normal answer (§6.13 "Chat link"): NOT_CHANGED in EDIT mode; LIMIT_REACHED when the AI
     * service says a page was wanted (`context.page.wanted`) but none could be opened.
     */
    private JsonNode pageRef(HarnessTurn t, JsonNode ctx) {
        JsonNode link = t.getRequest() == null ? null : t.getRequest().path("page");
        if (link != null && "EDIT".equals(link.path("mode").asString("")) && link.path("pageId").isString()) {
            return json.createObjectNode().put("pageId", link.path("pageId").asString()).put("action", "NOT_CHANGED");
        }
        if (ctx != null && ctx.path("page").path("wanted").asBoolean(false)) {
            return json.createObjectNode().putNull("pageId").put("action", "LIMIT_REACHED");
        }
        return null;
    }

    /** The rule ids that were off for an answer: strings only, each once. */
    private ArrayNode rulesOff(JsonNode reported) {
        ArrayNode out = json.createArrayNode();
        if (reported == null || !reported.isArray()) return out;
        Set<String> seen = new LinkedHashSet<>();
        for (JsonNode id : reported) if (id.isString() && !id.asString().isBlank()) seen.add(id.asString());
        seen.forEach(out::add);
        return out;
    }

    private JsonNode stats(JsonNode s) {
        ObjectNode o = json.createObjectNode();
        for (String k : List.of("ttftMs", "tokensPerSec", "outputTokens", "promptTokens", "totalMs")) {
            o.set(k, s.hasNonNull(k) ? s.get(k) : json.nullNode());
        }
        return o;
    }

    /** First 6 words of the first user message, trailing punctuation removed, ≤ 60 chars (HARNESS.md §9.2). */
    private String autoTitle(UUID chatId) {
        return messages.findByChatIdOrderByCreatedAtAsc(chatId, Limit.of(50)).stream()
                .filter(m -> m.getRole() == MessageRole.USER).findFirst()
                .map(m -> {
                    String[] words = m.getContent().strip().split("\\s+");
                    String t = String.join(" ", Arrays.copyOf(words, Math.min(6, words.length)));
                    t = t.replaceAll("[\\p{Punct}\\s។៕]+$", "");
                    return t.length() > 60 ? t.substring(0, 60).strip() : t;
                })
                .filter(s -> !s.isBlank()).orElse(null);
    }

    private static List<String> names(TurnStatus... s) {
        return Arrays.stream(s).map(Enum::name).toList();
    }
}
