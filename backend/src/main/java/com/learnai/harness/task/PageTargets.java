package com.learnai.harness.task;

import com.learnai.config.PagesProperties;
import com.learnai.dto.request.HarnessTurnRequest;
import com.learnai.entity.HarnessTurn;
import com.learnai.dto.response.PageDtos.PageProposalDto;
import com.learnai.entity.PageDoc;
import com.learnai.entity.PageProposal;
import com.learnai.entity.enums.ProposalJoin;
import com.learnai.entity.enums.ProposalKind;
import com.learnai.service.impl.PageServiceImpl;
import com.learnai.entity.enums.ProposalStatus;
import com.learnai.exception.ApiException;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.MessageRepository;
import com.learnai.repository.PageDocRepository;
import com.learnai.repository.PageProposalRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

import java.util.Map;
import java.util.UUID;

/** Shared checks and inputs of the page tasks (API_CONTRACT §6.13 "Turn tasks"). Lock: page:{pageId}. */
@Component
@RequiredArgsConstructor
public class PageTargets {

    /** A page within this many bytes of its size limit gets no AI turn. */
    static final int ROOM_BYTES = 16 * 1024;
    /** `page.markdown` sent to the AI service: the first 60,000 characters. */
    static final int MARKDOWN_CHARS = 60_000;

    private final PageDocRepository pages;
    private final PageProposalRepository proposals;
    private final MessageRepository messages;
    private final ChatRepository chats;
    private final PagesProperties limits;
    private final ObjectMapper json;

    public static String lock(UUID pageId) {
        return "page:" + pageId;
    }

    /** The caller's page with room to grow, or 400 / 404 / 413. */
    public PageDoc page(UUID userId, HarnessTurnRequest r) {
        if (r.target() == null || !"PAGE".equals(r.target().type())) {
            throw ApiException.validation("target", "This task needs target { type: PAGE, id }.");
        }
        PageDoc p = pages.findByIdAndUserId(r.target().id(), userId).orElseThrow(() -> ApiException.notFound("page"));
        if (p.getContentBytes() > limits.maxContentBytes() - ROOM_BYTES) {
            throw new ApiException(HttpStatus.PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE", "This page is too long for Lumen "
                    + "to add more.", Map.of("maxBytes", limits.maxContentBytes(), "bytes", p.getContentBytes()));
        }
        return p;
    }

    /** R3: one pending group per page, at most 12 proposals in it. */
    public void checkReview(UUID pageId, UUID groupId) {
        if (!reviewFree(pageId, groupId)) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "Accept or reject Lumen's suggestions first.",
                    Map.of("currentState", "REVIEW"));
        }
    }

    boolean reviewFree(UUID pageId, UUID groupId) {
        return !proposals.existsByPageIdAndStatusAndGroupIdNot(pageId, ProposalStatus.PENDING, groupId)
                && proposals.countByPageIdAndGroupIdAndStatus(pageId, groupId, ProposalStatus.PENDING)
                < limits.maxPendingProposals();
    }

    /** `taskInput` of the request as JSON (an empty object when absent). */
    public ObjectNode input(HarnessTurnRequest r) {
        return r.taskInput() == null ? json.createObjectNode() : (ObjectNode) json.valueToTree(r.taskInput());
    }

    /** The public `taskInput` stored with the turn. */
    public ObjectNode storedInput(HarnessTurn t) {
        JsonNode ti = t.getRequest() == null ? null : t.getRequest().path("taskInput");
        return ti instanceof ObjectNode o ? o.deepCopy() : json.createObjectNode();
    }

    /** The public fields plus `page` (§6.13 internal). A page deleted meanwhile gives an empty page block. */
    public ObjectNode taskInput(HarnessTurn t) {
        ObjectNode ti = storedInput(t);
        ObjectNode page = ti.putObject("page").put("id", t.getTargetId().toString());
        PageDoc p = pages.findById(t.getTargetId()).orElse(null);
        String md = p == null ? "" : p.getContent();
        boolean cut = md.codePointCount(0, md.length()) > MARKDOWN_CHARS;
        if (cut) md = md.substring(0, md.offsetByCodePoints(0, MARKDOWN_CHARS));
        page.put("title", p == null ? "" : p.getTitle()).put("markdown", md).put("truncated", cut);
        JsonNode w = p == null ? null : p.getWriting();
        page.set("request", w != null && w.hasNonNull("request") ? w.get("request") : json.nullNode());
        page.set("plan", w != null && w.hasNonNull("plan") ? w.get("plan") : json.nullNode());
        page.set("items", w != null && w.path("items").isArray() ? w.get("items") : json.createArrayNode());
        return ti;
    }

    /** A UUID field of the task input; required ones answer 400 when missing or malformed. */
    public static UUID uuid(JsonNode in, String field, boolean required) {
        JsonNode v = in.path(field);
        if (v.isMissingNode() || v.isNull()) {
            if (required) throw ApiException.validation("taskInput." + field, field + " is required.");
            return null;
        }
        try {
            return UUID.fromString(v.asString(""));
        } catch (IllegalArgumentException e) {
            throw ApiException.validation("taskInput." + field, field + " must be an id.");
        }
    }

    /** A string field with a length range (characters); null when absent and optional. */
    public static String text(JsonNode in, String field, int min, int max, boolean required) {
        JsonNode v = in.path(field);
        if (v.isMissingNode() || v.isNull()) {
            if (required) throw ApiException.validation("taskInput." + field, field + " is required.");
            return null;
        }
        String s = v.isString() ? v.asString() : null;
        int n = s == null ? -1 : s.codePointCount(0, s.length());
        if (s == null || n < min || n > max) {
            throw ApiException.validation("taskInput." + field, field + " must be " + min + "–" + max
                    + " characters.");
        }
        return s;
    }

    /** CURSOR {prefix, suffix ≤ 64} or END. */
    static JsonNode cursorOrEnd(JsonNode anchor) {
        String kind = anchor.path("kind").asString("");
        if ("END".equals(kind)) return anchor;
        if ("CURSOR".equals(kind)) {
            text(anchor, "prefix", 0, 64, false);
            text(anchor, "suffix", 0, 64, false);
            return anchor;
        }
        throw ApiException.validation("taskInput.anchor", "anchor must be CURSOR or END.");
    }

    /** RANGE {quote 1-6000, prefix and suffix 0-64, inline}; {@code inline} is a boolean, false when absent. */
    public static JsonNode range(JsonNode anchor) {
        if (!"RANGE".equals(anchor.path("kind").asString(""))) {
            throw ApiException.validation("anchor", "anchor must be RANGE.");
        }
        text(anchor, "quote", 1, 6000, true);
        text(anchor, "prefix", 0, 64, false);
        text(anchor, "suffix", 0, 64, false);
        JsonNode inline = anchor.path("inline");
        if (!inline.isMissingNode() && !inline.isNull() && !inline.isBoolean()) {
            throw ApiException.validation("anchor.inline", "inline must be true or false.");
        }
        return anchor;
    }

    /** {index, total}: total 1-12, index 1..total; null when absent. */
    public static JsonNode part(JsonNode part) {
        if (part == null || part.isMissingNode() || part.isNull()) return null;
        int total = part.path("total").isInt() ? part.get("total").asInt() : -1;
        int index = part.path("index").isInt() ? part.get("index").asInt() : -1;
        if (total < 1 || total > 12 || index < 1 || index > total) {
            throw ApiException.validation("part", "part needs total 1–12 and index 1 to total.");
        }
        return part;
    }

    /** A string field that must be one of the given values; null when absent and optional. */
    static String oneOf(JsonNode in, String field, java.util.Set<String> values, boolean required) {
        JsonNode v = in.path(field);
        if (v.isMissingNode() || v.isNull()) {
            if (required) throw ApiException.validation("taskInput." + field, field + " is required.");
            return null;
        }
        if (!v.isString() || !values.contains(v.asString())) {
            throw ApiException.validation("taskInput." + field, field + " must be one of " + values + ".");
        }
        return v.asString();
    }

    /**
     * apply of PAGE_EDIT and PAGE_CONTINUE (§6.13): page row locked; page gone or another group waiting → Discard;
     * {@code unchanged} → no row. Never reads or writes revision, title or content.
     */
    Proposed propose(HarnessTurn t, JsonNode finalizeResponse, ProposalKind kind) {
        PageDoc p = pages.findForUpdate(t.getTargetId()).orElseThrow(() -> new TaskHandler.Discard("page deleted"));
        JsonNode in = storedInput(t);
        UUID groupId = uuid(in, "groupId", true);
        if (!reviewFree(p.getId(), groupId)) throw new TaskHandler.Discard("another group is waiting for review");
        JsonNode f = finalizeResponse.path("data");
        if (f.path("unchanged").asBoolean(false)) return new Proposed(p.getId(), null, true);
        JsonNode part = in.path("part");
        PageProposal x = PageProposal.builder().pageId(p.getId()).userId(p.getUserId()).turnId(t.getId())
                .groupId(groupId).messageId(uuid(in, "messageId", false)).kind(kind)
                .op(in.path("op").asString(null)).tone(in.path("tone").asString(null))
                .instruction(in.path("instruction").asString(null)).anchor(in.path("anchor").deepCopy())
                .partIndex(part.path("index").isInt() ? (short) part.get("index").asInt() : null)
                .partTotal(part.path("total").isInt() ? (short) part.get("total").asInt() : null)
                .text(f.path("text").asString(""))
                .joinMode("INLINE".equals(f.path("join").asString("")) ? ProposalJoin.INLINE : ProposalJoin.BLOCK)
                .autoAccept(false)
                .warnings(f.path("warnings").isArray() ? f.get("warnings").deepCopy() : json.createArrayNode())
                .model(t.getModel() == null ? null : cut(t.getModel(), 100))
                .build();
        return new Proposed(p.getId(), PageServiceImpl.proposal(proposals.saveAndFlush(x)), false);
    }

    /** `done.data` of PAGE_EDIT and PAGE_CONTINUE: `{ pageId, proposal | null, unchanged }`. */
    public record Proposed(UUID pageId, PageProposalDto proposal, boolean unchanged) {}

    /** A message the caller may refer to: one of their chats. */
    void ownMessage(UUID userId, UUID messageId) {
        if (messageId == null) return;
        messages.findById(messageId).filter(m -> chats.findByIdAndUserId(m.getChatId(), userId).isPresent())
                .orElseThrow(() -> ApiException.notFound("message"));
    }

    /** The outline item with this id, or null. */
    static ObjectNode item(JsonNode writing, String id) {
        if (writing == null || !(writing.path("items") instanceof ArrayNode items)) return null;
        for (JsonNode i : items) if (id.equals(i.path("id").asString("")) && i instanceof ObjectNode o) return o;
        return null;
    }

    static String cut(String s, int maxCodePoints) {
        return s.codePointCount(0, s.length()) <= maxCodePoints ? s : s.substring(0, s.offsetByCodePoints(0, maxCodePoints));
    }

    static ApiException noPlan() {
        return new ApiException(HttpStatus.CONFLICT, "CONFLICT", "There is no outline to write.",
                Map.of("currentState", "NO_PLAN"));
    }

    static ApiException itemState(String status) {
        return new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This section is not waiting to be written.",
                Map.of("currentState", status));
    }
}
