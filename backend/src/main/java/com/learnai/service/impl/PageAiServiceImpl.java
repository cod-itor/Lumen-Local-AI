package com.learnai.service.impl;

import com.learnai.client.AiServiceClient;
import com.learnai.dto.request.PageRequests;
import com.learnai.dto.response.PageDtos.PageDto;
import com.learnai.dto.response.PageDtos.PageLimits;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.enums.Task;
import com.learnai.exception.ApiException;
import com.learnai.harness.TurnContext;
import com.learnai.harness.task.PageTargets;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.service.HarnessService;
import com.learnai.service.PageAiService;
import com.learnai.service.PageService;
import com.learnai.service.ProviderService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

@Slf4j
@Service
@RequiredArgsConstructor
public class PageAiServiceImpl implements PageAiService {

    /** The same cap as the text of a PAGE_EDIT turn (§6.13). */
    static final int MAX_TRANSLATE_CHARS = 6000;

    private final PageService pages;
    private final HarnessService harness;
    private final HarnessTurnRepository turns;
    private final ProviderService providers;
    private final TurnContext ctx;
    private final AiServiceClient ai;
    private final ObjectMapper json;

    /** The AI service sends the refusal as {@code {EN, KM}}: the person's answer language, else English. */
    static String refusalText(JsonNode refusal, String outputLanguage) {
        if (refusal.isString()) return refusal.asString();
        String km = refusal.path("KM").asString("");
        return "KM".equals(outputLanguage) && !km.isBlank() ? km : refusal.path("EN").asString(km);
    }

    @Override
    public PageDto startWriting(UUID userId, UUID pageId, PageRequests.StartWriting r) {
        String brief = r.brief().strip();
        int n = brief.codePointCount(0, brief.length());
        if (n < 1 || n > 2000) throw ApiException.validation("brief", "Describe the page in 1–2000 characters.");
        if (pages.aiBusy(userId, pageId)) throw busy();

        HarnessTurn asUser = HarnessTurn.builder().userId(userId).task(Task.MESSAGE)
                .request(json.createObjectNode()).build();
        ModelProvider p = providers.loadFresh(userId, providers.defaultProviderId(userId));
        ObjectNode req = json.createObjectNode();
        req.set("user", ctx.user(asUser));
        req.set("disabledRules", ctx.disabledRules(asUser));
        req.set("provider", ctx.provider(p));
        req.put("request", brief);
        JsonNode resp = ai.pagesPlan(req); // outside any transaction

        JsonNode guard = resp.path("guard");
        String action = guard.path("action").asString("ALLOW");
        if ("BLOCK".equals(action) || "SUPPORT".equals(action)) {
            Map<String, Object> details = new LinkedHashMap<>();
            details.put("action", action);
            JsonNode cats = guard.path("categories");
            details.put("category", cats.isArray() && !cats.isEmpty() ? cats.get(0).asString(null) : null);
            details.put("refusal", refusalText(guard.path("refusal"), req.path("user").path("outputLanguage").asString("")));
            throw new ApiException(HttpStatus.BAD_REQUEST, "GUARD_BLOCKED", "This request can't be written as a page.",
                    details);
        }
        JsonNode plan = resp.path("plan");
        if (!plan.isObject()) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "AI_SERVICE_UNAVAILABLE",
                    "Lumen couldn't plan this page. Try again.");
        }
        return pages.startWriting(userId, pageId, brief, plan); // locks the page and checks AI_BUSY again
    }

    @Override
    public PageDto stop(UUID userId, UUID pageId) {
        pages.aiBusy(userId, pageId); // 404 for another person's page
        cancelOpen(userId, pageId);
        return pages.get(userId, pageId);
    }

    @Override
    public void delete(UUID userId, UUID pageId, Long expectedRevision) {
        PageDto p = pages.get(userId, pageId);
        if (expectedRevision != null && expectedRevision.longValue() != p.revision()) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This page changed in the meantime.",
                    Map.of("currentState", "STALE"));
        }
        cancelOpen(userId, pageId); // a result that arrives later is discarded (the page is gone)
        pages.delete(userId, pageId, expectedRevision);
    }

    @Override
    public PageLimits limits(UUID userId, UUID providerId) {
        PageLimits base = pages.limits(userId);
        JsonNode aiPart = null;
        UUID id = providerId != null ? providerId : providers.defaultProviderId(userId);
        if (id != null) {
            ModelProvider p = providers.loadFresh(userId, id); // 404 for another person's provider
            try {
                ObjectNode req = json.createObjectNode();
                req.set("provider", ctx.provider(p));
                JsonNode resp = ai.pagesLimits(req);
                if (resp.path("available").asBoolean(false)) {
                    ObjectNode o = (ObjectNode) resp.deepCopy();
                    o.remove("available");
                    aiPart = o;
                }
            } catch (RuntimeException e) {
                log.debug("page limits unavailable: {}", e.getMessage());
            }
        }
        return new PageLimits(base.maxContentBytes(), base.maxPages(), base.maxVersions(), base.maxPendingProposals(),
                aiPart);
    }

    @Override
    public Object translate(UUID userId, UUID pageId, PageRequests.TranslatePage r) {
        String text = r.text();
        int n = text.codePointCount(0, text.length());
        if (n > MAX_TRANSLATE_CHARS) {
            throw new ApiException(HttpStatus.PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE",
                    "Translate at most 6000 characters at a time.", Map.of("maxChars", MAX_TRANSLATE_CHARS, "chars", n));
        }
        if (n < 1 || text.isBlank()) {
            throw ApiException.validation("text", "Translate 1–6000 characters at a time.");
        }
        String source = "KM".equals(r.target()) ? "EN" : "KM";
        if (Boolean.TRUE.equals(r.preview())) {
            pages.aiBusy(userId, pageId); // 404 for another person's page; stores nothing, no R3
            return Map.of("text", ai.translate(text, source, r.target()).path("text").asString(""));
        }
        if (r.anchor() == null || !r.anchor().isObject()) throw ApiException.validation("anchor", "anchor is required.");
        PageTargets.range(r.anchor());
        PageTargets.part(r.part());
        if (r.groupId() == null) throw ApiException.validation("groupId", "groupId is required.");
        pages.checkReview(userId, pageId, r.groupId());
        String translated = ai.translate(text, source, r.target()).path("text").asString(""); // outside any transaction
        return pages.insertTranslation(userId, pageId, r.groupId(), r.anchor(),
                r.part() == null || r.part().isNull() ? null : r.part(), translated);
    }

    /** Cancels the open turn holding {@code page:{id}}, through the same path as the harness cancel. */
    private void cancelOpen(UUID userId, UUID pageId) {
        for (UUID turnId : turns.findOpenByLockKey(PageTargets.lock(pageId))) {
            try {
                harness.cancel(userId, turnId, null);
            } catch (ApiException e) {
                // FINALIZING or already ended: the result is applied or discarded by the turn itself
                log.debug("page {} turn {} not cancelled: {}", pageId, turnId, e.getCode());
            }
        }
    }

    private static ApiException busy() {
        return new ApiException(HttpStatus.CONFLICT, "CONFLICT", "Lumen is still writing on this page.",
                Map.of("currentState", "AI_BUSY"));
    }
}
