package com.learnai.service.impl;

import com.learnai.client.AiFeatures;
import com.learnai.config.AppProperties;
import com.learnai.dto.request.ApprovalRequest;
import com.learnai.dto.request.CancelTurnRequest;
import com.learnai.dto.request.CompleteTurnRequest;
import com.learnai.dto.request.HarnessTurnRequest;
import com.learnai.dto.response.CancelTurnResponse;
import com.learnai.dto.response.TurnDto;
import com.learnai.dto.response.TurnResult;
import com.learnai.entity.Chat;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.PageDoc;
import com.learnai.entity.UserSettings;
import com.learnai.entity.enums.ProviderKind;
import com.learnai.entity.enums.Tab;
import com.learnai.entity.enums.Task;
import com.learnai.entity.enums.TurnStatus;
import com.learnai.exception.ApiException;
import com.learnai.harness.SseWriter;
import com.learnai.harness.TurnContext;
import com.learnai.harness.TurnFinalizer;
import com.learnai.harness.TurnOutcomeService;
import com.learnai.harness.TurnRegistry;
import com.learnai.harness.TurnRunner;
import com.learnai.harness.TurnStore;
import com.learnai.harness.task.TaskHandler;
import com.learnai.harness.task.TaskHandlers;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.repository.PageDocRepository;
import com.learnai.service.HarnessService;
import com.learnai.service.ProviderService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ScheduledExecutorService;

@Service
@RequiredArgsConstructor
public class HarnessServiceImpl implements HarnessService {

    private static final long STREAM_TIMEOUT_MS = Duration.ofMinutes(15).toMillis();

    private final ProviderService providerService;
    private final ChatRepository chats;
    private final AiFeatures features;
    private final HarnessTurnRepository turns;
    private final TurnStore store;
    private final TurnRunner runner;
    private final TurnFinalizer finalizer;
    private final TurnRegistry registry;
    private final TurnOutcomeService outcomes;
    private final TurnContext ctx;
    private final AppProperties props;
    private final ObjectMapper json;
    private final ExecutorService turnExecutor;
    private final ScheduledExecutorService sseHeartbeat;
    private final TaskHandlers handlers;
    private final PageDocRepository pages;

    @Override
    public SseEmitter startTurn(UUID userId, HarnessTurnRequest r) {
        TaskHandler handler = r.task() == Task.MESSAGE ? null : handlers.get(r.task()).orElseThrow(() ->
                new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "FEATURE_UNAVAILABLE",
                        "This task is not available yet."));
        ModelProvider p;
        try {
            p = providerService.forTurn(userId, r.providerId());
            if (p.getKind() == ProviderKind.REMOTE_URL && !props.harness().remoteUrlEnabled()) {
                throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "FEATURE_UNAVAILABLE",
                        "Remote model endpoints are turned off on this server.");
            }
        } catch (ApiException e) {
            // No turn exists, so no onTerminal: a Model Test case records the refusal itself.
            if (handler != null && "FEATURE_UNAVAILABLE".equals(e.getCode())) {
                outcomes.onRefused(handler, userId, r, e.getCode());
            }
            throw e;
        }
        UserSettings s = ctx.settings(userId);
        String outLang = r.outputLanguage() != null ? r.outputLanguage().name() : s.getOutputLanguage().name();
        if (handler == null) checkMessageFeatures(userId, r);
        if (handler == null) checkPageLink(userId, r);
        TurnStore.Created created = handler == null ? store.createMessageTurn(userId, r, p, ttl(), outLang)
                : store.createTaskTurn(userId, r, p, ttl(), handler.target(userId, r));

        SseEmitter emitter = new SseEmitter(STREAM_TIMEOUT_MS);
        SseWriter writer = new SseWriter(emitter, json, sseHeartbeat);
        TurnRegistry.Handle h = registry.register(created.turnId(), writer);
        writer.onDisconnect(h::requestCancel);
        turnExecutor.submit(() -> runner.run(created.turnId(), h));
        return emitter;
    }

    @Override
    public SseEmitter approve(UUID userId, UUID turnId, ApprovalRequest r) {
        HarnessTurn t = turns.findByIdAndUserId(turnId, userId).orElseThrow(this::turnNotFound);
        if (t.getStatus() == TurnStatus.AWAITING_APPROVAL && t.getExpiresAt().isBefore(Instant.now())) {
            if (store.transition(turnId, TurnStatus.EXPIRED, TurnStatus.AWAITING_APPROVAL)) outcomes.onTerminal(turnId);
            throw new ApiException(HttpStatus.GONE, "TURN_EXPIRED", "This request expired. Please try again.");
        }
        if (t.getStatus().isTerminal()) throw alreadyCompleted();
        if (t.getStatus() != TurnStatus.AWAITING_APPROVAL) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This request is not waiting for approval.");
        }
        String query;
        if ("EDIT".equals(r.decision())) {
            query = r.content() == null ? "" : r.content().strip();
            if (query.isEmpty() || query.length() > 200) {
                throw ApiException.validation("content", "Enter a search of 1–200 characters.");
            }
        } else {
            query = t.getPrepareContext() == null ? "" : t.getPrepareContext().path("webQuery").asString("");
            if (query.isBlank()) query = t.getRequest().path("approvedQuery").asString("");
        }
        if (!store.approve(turnId, query, ttl())) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This request is not waiting for approval.");
        }
        SseEmitter emitter = new SseEmitter(STREAM_TIMEOUT_MS);
        SseWriter writer = new SseWriter(emitter, json, sseHeartbeat);
        TurnRegistry.Handle h = registry.register(turnId, writer);
        writer.onDisconnect(h::requestCancel);
        turnExecutor.submit(() -> runner.run(turnId, h));
        return emitter;
    }

    @Override
    public TurnResult complete(UUID userId, UUID turnId, CompleteTurnRequest r) {
        HarnessTurn t = turns.findByIdAndUserId(turnId, userId).orElseThrow(this::turnNotFound);
        if (t.getStatus() == TurnStatus.EXPIRED
                || (t.getStatus() == TurnStatus.READY && t.getExpiresAt().isBefore(Instant.now()))) {
            if (store.transition(turnId, TurnStatus.EXPIRED, TurnStatus.READY)) outcomes.onTerminal(turnId);
            throw new ApiException(HttpStatus.GONE, "TURN_EXPIRED", "This request expired. Please try again.");
        }
        if (t.getStatus().isTerminal()) throw alreadyCompleted();
        if (t.getStatus() != TurnStatus.READY || t.getAttempt() != r.attempt()) {
            throw new ApiException(HttpStatus.CONFLICT, "TURN_NOT_READY", "This request is not waiting for an answer.");
        }
        if (r.content().getBytes(StandardCharsets.UTF_8).length > props.harness().maxCompletionKb() * 1024) {
            throw new ApiException(HttpStatus.CONTENT_TOO_LARGE, "PAYLOAD_TOO_LARGE", "The answer is too long.");
        }
        if ("ABORTED".equals(r.finishReason()) && t.getTask() != Task.MESSAGE) {
            if (store.transition(turnId, TurnStatus.CANCELLED, TurnStatus.READY)) outcomes.onTerminal(turnId);
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "Stopped. Nothing was saved.");
        }
        ObjectNode output = json.createObjectNode().put("content", r.content()).put("finishReason", r.finishReason());
        output.set("stats", r.stats() == null ? json.createObjectNode() : json.valueToTree(r.stats()));
        TurnFinalizer.Outcome o = finalizer.finalizeAndApply(turnId, TurnStatus.READY, output, null);
        return switch (o) {
            case TurnFinalizer.Terminal(var result) -> result;
            case TurnFinalizer.Retry rt -> {
                Map<String, Object> details = new LinkedHashMap<>();
                details.put("reason", rt.reason());
                details.put("errors", rt.errors());
                details.put("attemptsLeft", rt.attemptsLeft());
                details.put("repairMessages", rt.repairMessages());
                throw new ApiException(HttpStatus.UNPROCESSABLE_CONTENT, "SCHEMA_INVALID",
                        "The model returned an invalid answer. Retrying…", details);
            }
            case TurnFinalizer.Failed f -> throw new ApiException(statusFor(f.code()), f.code(), f.message());
            case TurnFinalizer.Lost l -> throw new ApiException(HttpStatus.CONFLICT, "TURN_NOT_READY",
                    "This request is not waiting for an answer.");
        };
    }

    @Override
    public CancelTurnResponse cancel(UUID userId, UUID turnId, CancelTurnRequest r) {
        HarnessTurn t = turns.findByIdAndUserId(turnId, userId).orElseThrow(this::turnNotFound);
        String reason = r == null || r.reason() == null ? "USER" : r.reason();
        if (t.getStatus().isTerminal()) throw alreadyCompleted();
        if (t.getStatus() == TurnStatus.FINALIZING) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "The answer is being saved.");
        }
        if ("CLIENT_ERROR".equals(reason)) {
            String code = r.errorCode() == null || r.errorCode().isBlank() ? "PROVIDER_ERROR" : r.errorCode();
            if (!store.fail(turnId, code, TurnStatus.READY)) {
                throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This request is not waiting for an answer.");
            }
            outcomes.onTerminal(turnId);
            return new CancelTurnResponse(turnId, TurnStatus.FAILED);
        }
        if (t.getStatus() == TurnStatus.GENERATING) {
            var h = registry.get(turnId);
            if (h.isPresent()) {
                boolean partial = t.getTask() == Task.MESSAGE && h.get().partialChars.get() > 0;
                h.get().requestCancel();
                return new CancelTurnResponse(turnId, partial ? TurnStatus.FINALIZING : TurnStatus.CANCELLED);
            }
        }
        if (!store.transition(turnId, TurnStatus.CANCELLED, TurnStatus.PREPARING, TurnStatus.AWAITING_APPROVAL,
                TurnStatus.READY, TurnStatus.GENERATING)) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This request already finished.");
        }
        outcomes.onTerminal(turnId);
        registry.get(turnId).ifPresent(h -> {
            h.requestCancel();
            if (h.writer != null) h.writer.finish("cancelled", Map.of("turnId", turnId));
        });
        return new CancelTurnResponse(turnId, TurnStatus.CANCELLED);
    }

    @Override
    public TurnDto getTurn(UUID userId, UUID turnId) {
        HarnessTurn t = turns.findByIdAndUserId(turnId, userId).orElseThrow(this::turnNotFound);
        return new TurnDto(t.getId(), t.getTask(), t.getStatus(), t.getGeneration(), t.getAttempt(), t.getErrorCode(),
                t.getCreatedAt(), t.getExpiresAt(), t.getResultMessageId());
    }

    /**
     * A MESSAGE that needs a feature the AI service reports off is refused before the user message is saved.
     * While the AI service cannot be reached nothing is refused here; the turn then fails as before. A Khmer answer
     * without translation is not refused: the AI service answers in English with a notice (it alone sees a Khmer
     * question or "answer in Khmer" in the text). Web search on while the search service is not running is not
     * refused either: web search is on by default, and the AI service answers such a turn as chat with a note
     * (`webOutcome` UNAVAILABLE).
     */
    /** §6.13 "Chat link": EDIT needs the caller's page. */
    private void checkPageLink(UUID userId, HarnessTurnRequest r) {
        if (r.page() == null || !"EDIT".equals(r.page().mode())) return;
        if (r.page().pageId() == null) throw ApiException.validation("page.pageId", "EDIT needs the page id.");
        PageDoc page = pages.findByIdAndUserId(r.page().pageId(), userId)
                .orElseThrow(() -> ApiException.notFound("page"));
        Integer section = r.page().section();
        if (section != null && section > PageMarkdown.sectionCount(page.getContent())) {
            throw ApiException.validation("page.section", "page.section must be 0 to the page's section count.");
        }
    }

        private void checkMessageFeatures(UUID userId, HarnessTurnRequest r) {
        Chat chat = r.chatId() == null ? null : chats.findByIdAndUserId(r.chatId(), userId).orElse(null);
        if (chat == null) return; // the store answers 400 / 404
        if (chat.getTab() == Tab.DOCS) features.requireIfKnown(AiFeatures.Feature.DOCUMENTS);
        if (chat.getTab() == Tab.CHAT && Boolean.TRUE.equals(r.webSearch())) {
            features.requireInstalledIfKnown(AiFeatures.Feature.WEB_SEARCH);
        }
    }

    private Duration ttl() {
        return Duration.ofMinutes(props.harness().turnTtlMinutes());
    }

    private ApiException turnNotFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "TURN_NOT_FOUND", "Request not found.");
    }

    private static ApiException alreadyCompleted() {
        return new ApiException(HttpStatus.CONFLICT, "TURN_ALREADY_COMPLETED", "This request already finished.");
    }

    private static HttpStatus statusFor(String code) {
        return switch (code) {
            case "AI_SERVICE_UNAVAILABLE" -> HttpStatus.SERVICE_UNAVAILABLE;
            case "AI_TIMEOUT" -> HttpStatus.GATEWAY_TIMEOUT;
            default -> HttpStatus.INTERNAL_SERVER_ERROR;
        };
    }
}
