package com.learnai.harness;

import com.learnai.client.AiEvent;
import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.config.AppProperties;
import com.learnai.dto.response.MessageDto;
import com.learnai.entity.Chat;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.Message;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.enums.GenerationSide;
import com.learnai.entity.enums.MessageStatus;
import com.learnai.entity.enums.Tab;
import com.learnai.entity.enums.Task;
import com.learnai.entity.enums.TurnStatus;
import com.learnai.harness.task.TaskHandlers;
import com.learnai.mapper.MessageMapper;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.repository.MessageRepository;
import com.learnai.exception.ApiException;
import com.learnai.service.PageService;
import com.learnai.service.ProviderService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Runs one turn on a virtual thread (BACKEND.md §7.3). Never throws; always ends the stream. */
@Slf4j
@Component
@RequiredArgsConstructor
public class TurnRunner {

    private static final List<TurnStatus> PREP = List.of(TurnStatus.PREPARING);

    private final HarnessTurnRepository turns;
    private final ChatRepository chats;
    private final MessageRepository messages;
    private final TurnStore store;
    private final TurnFinalizer finalizer;
    private final TurnOutcomeService outcomes;
    private final TurnRegistry registry;
    private final TurnContext ctx;
    private final HistoryBuilder history;
    private final ProviderService providers;
    private final AiServiceClient ai;
    private final MessageMapper mapper;
    private final ObjectMapper json;
    private final AppProperties props;
    private final TaskHandlers handlers;
    private final PageLink pageLink;
    private final PageService pageService;

    public void run(UUID turnId, TurnRegistry.Handle h) {
        SseWriter w = h.writer;
        try {
            prepareAndGenerate(turnId, h, w);
        } catch (AiServiceException e) {
            failOpen(turnId, w, e.getCode(), e.getMessage(), e.isRetryable(), e.getDetails());
        } catch (RuntimeException e) {
            log.error("turn {} failed", turnId, e);
            failOpen(turnId, w, "INTERNAL_ERROR", "Something went wrong. Please try again.", true);
        } finally {
            registry.remove(turnId);
            w.complete();
        }
    }

    private void prepareAndGenerate(UUID turnId, TurnRegistry.Handle h, SseWriter w) {
        HarnessTurn t = turns.findById(turnId).orElseThrow();
        ModelProvider p = providers.loadFresh(t.getUserId(), t.getProviderId());
        Message user = t.getUserMessageId() == null ? null : messages.findById(t.getUserMessageId()).orElse(null);
        Map<String, Object> started = new LinkedHashMap<>();
        started.put("turnId", t.getId());
        started.put("task", t.getTask());
        started.put("generation", t.getGeneration());
        started.put("userMessage", user == null ? null : mapper.toDto(user));
        started.put("expiresAt", t.getExpiresAt());
        w.send("turn", started);

        ObjectNode req;
        if (t.getTask() == Task.MESSAGE) {
            Chat chat = chats.findById(t.getChatId()).orElseThrow();
            req = prepareRequest(t, p, chat, user);
        } else {
            req = taskRequest(t, p);
        }
        for (AiEvent ev : ai.prepare(req).takeUntilOther(h.cancel.asMono()).toIterable()) {
            JsonNode d = ev.data();
            switch (ev.name()) {
                case "status" -> w.send("status", StatusRelay.publicStatus(d, json));
                case "sources" -> w.send("sources", publicSources(d));
                case "tools" -> w.send("tools", d);
                case "blocked" -> {
                    outcomes.saveGuardEvents(turnId, d.path("guardEvents"));
                    if (t.getTask() == Task.MESSAGE) prepareTimeAnswer(t, d, true, w);
                    else taskBlocked(t, d, w);
                    return;
                }
                case "page" -> {
                    outcomes.saveGuardEvents(turnId, d.path("guardEvents"));
                    if (t.getTask() == Task.MESSAGE) pageAnswer(t, d, w);
                    else failOpen(turnId, w, "INTERNAL_ERROR", "This task cannot open a page.", false);
                    return;
                }
                case "answer" -> {
                    outcomes.saveGuardEvents(turnId, d.path("guardEvents"));
                    if (t.getTask() == Task.MESSAGE) codeAnswer(t, d, w);
                    else failOpen(turnId, w, "INTERNAL_ERROR", "This task cannot answer at prepare time.", false);
                    return;
                }
                case "abstained" -> {
                    if (t.getTask() == Task.MESSAGE) prepareTimeAnswer(t, d, false, w);
                    else failOpen(turnId, w, "INTERNAL_ERROR", "This task cannot abstain.", false);
                    return;
                }
                case "needs_approval" -> {
                    store.savePrepared(turnId, d.path("context"), null);
                    if (!w.isOpen() || !store.transition(turnId, TurnStatus.AWAITING_APPROVAL, TurnStatus.PREPARING)) {
                        cancelIfOpen(turnId, w);
                        return;
                    }
                    w.finish("approval", Map.of("turnId", turnId, "kind", "SEARCH_QUERY",
                            "content", d.path("query").asString("")));
                    return;
                }
                case "prepared" -> {
                    outcomes.saveGuardEvents(turnId, d.path("guardEvents"));
                    prepared(t, p, d, h, w);
                    return;
                }
                case "error" -> {
                    failOpen(turnId, w, d.path("code").asString("AI_ERROR"),
                            d.path("message").asString("The AI service failed."), d.path("retryable").asBoolean(true),
                            AiServiceException.details(d));
                    return;
                }
                default -> log.debug("ignoring prepare event {}", ev.name());
            }
        }
        if (h.cancelRequested.get()) cancelIfOpen(turnId, w);
        else failOpen(turnId, w, "AI_SERVICE_UNAVAILABLE", "The AI service stopped unexpectedly.", true);
    }

    private ObjectNode prepareRequest(HarnessTurn t, ModelProvider p, Chat chat, Message user) {
        JsonNode r = t.getRequest();
        ObjectNode req = json.createObjectNode().put("turnId", t.getId().toString()).put("task", t.getTask().name())
                .put("attempt", (int) t.getAttempt());
        req.set("user", ctx.prepareUser(t));
        req.set("provider", ctx.provider(p));
        req.set("disabledRules", ctx.disabledRules(t));
        ObjectNode c = req.putObject("chat").put("id", chat.getId().toString()).put("tab", chat.getTab().name());
        var docs = c.putArray("documentIds");
        if (chat.getTab() == Tab.DOCS) chat.getDocumentIds().forEach(d -> docs.add(d.toString()));
        ObjectNode in = req.putObject("input").put("content", user == null ? "" : user.getContent())
                .put("webSearch", chat.getTab() == Tab.CHAT && r.path("webSearch").asBoolean(false));
        in.set("approvedQuery", r.path("approvedQuery").isString() ? r.get("approvedQuery") : json.nullNode());
        HistoryBuilder.History hist = history.build(chat.getId(), user == null ? null : user.getParentId());
        req.set("history", json.valueToTree(hist.messages()));
        req.put("previousUserMessage", hist.previousUserMessage());
        req.set("previousAnswer", previousAnswer(hist.previousAnswer()));
        req.putNull("taskInput");
        req.set("pages", pageLink.prepareBlock(t, chat));
        return req;
    }

    /**
     * Internal (agreed with the AI service): the answer a rewrite chip works on, so the rewritten answer keeps its
     * citations. {@code sources} as stored in its meta; {@code truncated} when the model was cut by the length limit.
     */
    JsonNode previousAnswer(Message m) {
        if (m == null) return json.nullNode();
        JsonNode meta = m.getMeta() == null ? json.createObjectNode() : m.getMeta();
        String finish = meta.path("finishReason").isString() ? meta.get("finishReason").asString() : null;
        ObjectNode out = json.createObjectNode().put("messageId", m.getId().toString())
                .put("status", m.getStatus().name()).put("finishReason", finish)
                .put("truncated", "LENGTH".equals(finish));
        out.set("sources", meta.path("sources").isArray() ? meta.get("sources") : json.createArrayNode());
        return out;
    }

    private ObjectNode taskRequest(HarnessTurn t, ModelProvider p) {
        ObjectNode req = json.createObjectNode().put("turnId", t.getId().toString()).put("task", t.getTask().name())
                .put("attempt", (int) t.getAttempt());
        req.set("user", ctx.prepareUser(t));
        req.set("provider", ctx.provider(p));
        req.set("disabledRules", ctx.disabledRules(t));
        req.putNull("chat");
        req.putObject("input").put("content", "").put("webSearch", false).putNull("approvedQuery");
        req.putArray("history");
        req.putNull("previousUserMessage");
        req.set("taskInput", handlers.get(t.getTask()).orElseThrow().taskInput(t));
        return req;
    }

    /** A non-MESSAGE task blocked by input guardrails: nothing is stored, the client gets the refusal. */
    private void taskBlocked(HarnessTurn t, JsonNode d, SseWriter w) {
        store.savePrepared(t.getId(), d.path("context"), null);
        if (!store.transition(t.getId(), TurnStatus.BLOCKED, TurnStatus.PREPARING)) {
            cancelIfOpen(t.getId(), w);
            return;
        }
        outcomes.taskEffects(t.getId());
        outcomes.writeMetrics(t.getId(), null, null, null);
        Map<String, Object> ev = new LinkedHashMap<>();
        ev.put("action", d.path("action").asString("BLOCK"));
        ev.put("message", null);
        ev.put("refusal", d.path("content").asString(""));
        ev.put("categories", d.path("categories"));
        w.finish("blocked", ev);
    }

    /**
     * The prepare stream ended with `page` (§6.13 "Chat link"): the fixed reply is saved as a COMPLETE message with
     * `meta.page`. CREATE also makes the page, in the same transaction as the message.
     */
    private void pageAnswer(HarnessTurn t, JsonNode d, SseWriter w) {
        UUID id = t.getId();
        String action = d.path("action").asString("");
        JsonNode context = d.path("context");
        UUID editPage = PageLink.editPageId(t);
        if ("CREATE".equals(action) && !pageService.canCreate(t.getUserId())) {
            failOpen(id, w, "QUOTA_EXCEEDED", "Your account has no room for another page.", true);
            return;
        }
        ObjectNode guard = json.createObjectNode()
                .put("action", context.path("inputGuard").path("action").asString("ALLOW"));
        guard.set("categories", json.createArrayNode());
        guard.put("profile", ctx.guardProfile(t, ctx.settings(t.getUserId())).name());
        ObjectNode grounding = json.createObjectNode().put("level", "NOT_APPLICABLE").put("supportedRatio", 0)
                .put("removedUrls", 0).put("removedCitations", 0).put("hasSpecificFacts", false);
        grounding.putArray("sentences");
        MessageDto msg;
        try {
            msg = store.applyMessage(id, PREP, TurnStatus.COMPLETED, context, turn -> {
                ObjectNode ref = json.createObjectNode();
                switch (action) {
                    case "CREATE" -> ref.put("pageId", (d.path("fromChat").isObject()
                            ? pageService.createFromChat(turn.getUserId(), turn.getChatId(), turn.getUserMessageId(),
                                    d.path("fromChat").path("title").asString(""))
                            : d.path("fromMessage").isObject()
                            ? pageService.createFromMessage(turn.getUserId(), turn.getChatId(),
                                    uuidOrNull(d.path("fromMessage").path("messageId")),
                                    d.path("fromMessage").path("title").asString(""))
                            : pageService.createForChat(turn.getUserId(), turn.getChatId(),
                                    d.path("plan").isObject() ? d.get("plan") : null, d.path("request").asString("")))
                            .toString());
                    case "INSTRUCT", "ASK_TARGET" -> {
                        if (editPage == null) ref.putNull("pageId");
                        else ref.put("pageId", editPage.toString());
                    }
                    default -> throw new IllegalStateException("unknown page action " + action);
                }
                ref.put("action", action);
                if ("INSTRUCT".equals(action)) {
                    ref.set("instruction", d.path("instruction"));
                    ref.put("groupId", UUID.randomUUID().toString());
                }
                return new TurnStore.MessageResult(d.path("content").asString(""),
                        d.path("originalContent").asString(null), d.path("translations"), MessageStatus.COMPLETE, guard,
                        grounding, d.path("suggestions"), null, null, null, ref);
            });
        } catch (ApiException e) {
            failOpen(id, w, e.getCode(), e.getMessage(), true);
            return;
        }
        if (msg == null) {
            cancelIfOpen(id, w);
            return;
        }
        outcomes.writeMetrics(id, null, null, null);
        w.finish("done", new com.learnai.dto.response.TurnResult(id, Task.MESSAGE, TurnStatus.COMPLETED, msg, null,
                null, null));
    }

    /**
     * Internal `answer`: the AI service answered in code with no model call ("in khmer" on the earlier answer, or the
     * fixed "translation is not installed" text). Saved as a normal COMPLETE answer with the event's sources;
     * {@code fromMessageId} is kept as meta.translatedFrom only when it is a message of this chat.
     */
    private void codeAnswer(HarnessTurn t, JsonNode d, SseWriter w) {
        UUID id = t.getId();
        if (!d.path("content").isString() || d.get("content").asString().isBlank()) {
            failOpen(id, w, "INTERNAL_ERROR", "The AI service sent an empty answer.", true);
            return;
        }
        ObjectNode context = d.path("context").isObject() ? (ObjectNode) d.get("context").deepCopy()
                : json.createObjectNode();
        context.set("sources", d.path("sources").isArray() ? d.get("sources") : json.createArrayNode());
        UUID from = uuidOrNull(d.path("fromMessageId"));
        if (from != null && messages.findById(from).filter(m -> m.getChatId().equals(t.getChatId())).isEmpty()) {
            from = null;
        }
        ObjectNode guard = json.createObjectNode()
                .put("action", context.path("inputGuard").path("action").asString("ALLOW"));
        guard.set("categories", json.createArrayNode());
        guard.put("profile", ctx.guardProfile(t, ctx.settings(t.getUserId())).name());
        MessageDto msg = store.applyMessage(id, PREP, TurnStatus.COMPLETED, new TurnStore.MessageResult(
                d.path("content").asString(), d.path("originalContent").asString(null),
                d.path("translations").isObject() ? d.get("translations") : json.createObjectNode(),
                MessageStatus.COMPLETE, guard, null, json.createArrayNode(), null, null, null, null, from), context);
        if (msg == null) {
            cancelIfOpen(id, w);
            return;
        }
        outcomes.writeMetrics(id, null, null, null);
        w.finish("done", new com.learnai.dto.response.TurnResult(id, Task.MESSAGE, TurnStatus.COMPLETED, msg, null,
                null, null));
    }

    private static UUID uuidOrNull(JsonNode n) {
        if (n == null || !n.isString()) return null;
        try {
            return UUID.fromString(n.asString());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    /** `blocked` / `abstained` decided at prepare time: saved through the MESSAGE handler (§7.3). */
    private void prepareTimeAnswer(HarnessTurn t, JsonNode d, boolean blocked, SseWriter w) {
        JsonNode context = d.path("context");
        MessageStatus ms;
        TurnStatus ts;
        ObjectNode guard = json.createObjectNode();
        if (blocked) {
            boolean support = "SUPPORT".equals(d.path("action").asString());
            ms = support ? MessageStatus.COMPLETE : MessageStatus.BLOCKED;
            ts = TurnStatus.BLOCKED;
            guard.put("action", support ? "SUPPORT" : "BLOCK");
            guard.set("categories", d.path("categories"));
        } else {
            ms = MessageStatus.ABSTAINED;
            ts = TurnStatus.ABSTAINED;
            guard.put("action", context.path("inputGuard").path("action").asString("ALLOW"));
            guard.set("categories", json.createArrayNode());
        }
        guard.put("profile", ctx.guardProfile(t, ctx.settings(t.getUserId())).name());
        ObjectNode grounding = json.createObjectNode().put("level", blocked ? "NOT_APPLICABLE" : "ABSTAINED")
                .put("supportedRatio", 0).put("removedUrls", 0).put("removedCitations", 0)
                .put("hasSpecificFacts", false);
        grounding.putArray("sentences");
        MessageDto msg = store.applyMessage(t.getId(), PREP, ts, new TurnStore.MessageResult(
                d.path("content").asString(""), d.path("originalContent").asString(null), d.path("translations"), ms,
                guard, grounding, blocked ? json.createArrayNode() : d.path("suggestions"), null, null, null), context);
        if (msg == null) {
            cancelIfOpen(t.getId(), w);
            return;
        }
        outcomes.writeMetrics(t.getId(), null, null, null);
        if (blocked) {
            Map<String, Object> ev = new LinkedHashMap<>();
            ev.put("action", d.path("action").asString("BLOCK"));
            ev.put("message", msg);
            ev.put("refusal", d.path("content").asString(""));
            ev.put("categories", d.path("categories"));
            w.finish("blocked", ev);
        } else {
            w.finish("abstained", Map.of("message", msg));
        }
    }

    private void prepared(HarnessTurn t, ModelProvider p, JsonNode d, TurnRegistry.Handle h, SseWriter w) {
        UUID id = t.getId();
        store.savePrepared(id, d.path("context"), d.path("messages"));
        Duration ttl = Duration.ofMinutes(props.harness().turnTtlMinutes());
        if (t.getGeneration() == GenerationSide.CLIENT) {
            if (!w.isOpen() || !store.toReady(id, ttl)) {
                cancelIfOpen(id, w);
                return;
            }
            Map<String, Object> ev = new LinkedHashMap<>();
            ev.put("turnId", id);
            ev.put("messages", d.path("messages"));
            ev.put("params", d.path("params"));
            ev.put("outputSchema", d.path("outputSchema"));
            ev.put("modelProfile", d.path("modelProfile"));
            ev.put("clientGuard", d.path("clientGuard"));
            ev.put("attempt", (int) t.getAttempt());
            w.finish("prepared", ev);
            return;
        }
        if (!store.transition(id, TurnStatus.GENERATING, TurnStatus.PREPARING)) {
            cancelIfOpen(id, w);
            return;
        }
        w.send("status", Map.of("stage", "GENERATING"));
        generateLoop(t, p, d, h, w);
    }

    private void generateLoop(HarnessTurn t, ModelProvider p, JsonNode prepared, TurnRegistry.Handle h, SseWriter w) {
        UUID id = t.getId();
        ArrayNode msgs = (ArrayNode) prepared.path("messages").deepCopy();
        while (true) {
            ObjectNode g = json.createObjectNode().put("turnId", id.toString());
            g.set("disabledRules", ctx.disabledRules(t));
            ObjectNode target = g.putObject("target").put("kind", p.getKind().name()).put("model", p.getModel());
            if (p.getBaseUrl() != null) target.put("baseUrl", p.getBaseUrl());
            g.set("messages", msgs);
            g.set("params", prepared.path("params"));
            g.set("outputSchema", prepared.path("outputSchema"));
            g.set("modelProfile", prepared.path("modelProfile"));
            g.set("clientGuard", prepared.path("clientGuard"));

            StringBuilder buf = new StringBuilder();
            JsonNode done = null;
            for (AiEvent ev : ai.generate(g).takeUntilOther(h.cancel.asMono()).toIterable()) {
                JsonNode d = ev.data();
                switch (ev.name()) {
                    case "queued" -> w.send("status", Map.of("stage", "QUEUED",
                            "detail", String.valueOf(d.path("position").asInt())));
                    // LOADING_MODEL: the model is not in memory yet, the first token comes late.
                    case "status" -> w.send("status", StatusRelay.publicStatus(d, json));
                    case "token" -> {
                        String text = d.path("text").asString("");
                        buf.append(text);
                        h.partialChars.set(buf.length());
                        w.send("token", Map.of("text", text));
                    }
                    case "done" -> done = d;
                    case "error" -> {
                        failOpen(id, w, d.path("code").asString("PROVIDER_ERROR"),
                                d.path("message").asString("The model failed to answer."),
                                d.path("retryable").asBoolean(true), AiServiceException.details(d));
                        return;
                    }
                    default -> log.debug("ignoring generate event {}", ev.name());
                }
            }
            JsonNode output;
            if (done != null && !h.cancelRequested.get()) {
                output = done;
            } else if (h.cancelRequested.get()) {
                if (t.getTask() != Task.MESSAGE || buf.toString().isBlank()) {
                    cancelIfOpen(id, w);
                    return;
                }
                ObjectNode partial = json.createObjectNode().put("content", buf.toString())
                        .put("finishReason", "ABORTED");
                partial.putObject("stats").put("model", p.getModel());
                output = partial;
            } else {
                failOpen(id, w, "AI_SERVICE_UNAVAILABLE", "The model stream ended unexpectedly.", true);
                return;
            }

            TurnFinalizer.Outcome o = finalizer.finalizeAndApply(id, TurnStatus.GENERATING, output, w);
            switch (o) {
                case TurnFinalizer.Terminal(var result) -> {
                    if (result.status() == TurnStatus.CANCELLED) w.finish("cancelled", Map.of("turnId", id));
                    else w.finish("done", result);
                    return;
                }
                case TurnFinalizer.Retry r -> {
                    w.send("retry", Map.of("attempt", r.attempt(), "reason", r.reason()));
                    for (JsonNode m : r.repairMessages()) msgs.add(m);
                    h.partialChars.set(0);
                }
                case TurnFinalizer.Failed f -> {
                    w.finish("error", error(f.code(), f.message(), f.retryable()));
                    return;
                }
                case TurnFinalizer.Lost l -> {
                    return;
                }
            }
        }
    }

    private void cancelIfOpen(UUID id, SseWriter w) {
        if (store.transition(id, TurnStatus.CANCELLED, TurnStatus.PREPARING, TurnStatus.AWAITING_APPROVAL,
                TurnStatus.READY, TurnStatus.GENERATING)) {
            outcomes.onTerminal(id);
        }
        w.finish("cancelled", Map.of("turnId", id));
    }

    private void failOpen(UUID id, SseWriter w, String code, String message, boolean retryable) {
        failOpen(id, w, code, message, retryable, null);
    }

    /** `details` (`{feature, reason}` of a refusal, nothing else) goes to the client's `error` event; null = none. */
    private void failOpen(UUID id, SseWriter w, String code, String message, boolean retryable, Object details) {
        if (store.fail(id, code, TurnStatus.PREPARING, TurnStatus.AWAITING_APPROVAL, TurnStatus.READY,
                TurnStatus.GENERATING, TurnStatus.FINALIZING)) {
            outcomes.onTerminal(id);
        }
        Map<String, Object> e = new LinkedHashMap<>(error(code, message, retryable));
        if (details != null) e.put("details", details);
        w.finish("error", e);
    }

    private static Map<String, Object> error(String code, String message, boolean retryable) {
        return Map.of("code", code, "message", message, "retryable", retryable);
    }

    private JsonNode publicSources(JsonNode items) {
        ArrayNode out = json.createArrayNode();
        for (JsonNode s : items) {
            ObjectNode c = (ObjectNode) s.deepCopy();
            c.remove(List.of("text", "chunkEmbeddingAvailable"));
            out.add(c);
        }
        return out;
    }
}
