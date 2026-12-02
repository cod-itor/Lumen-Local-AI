package com.learnai.service.impl;

import com.learnai.config.PagesProperties;
import com.learnai.dto.request.PageRequests;
import com.learnai.dto.response.PageDtos.PageDto;
import com.learnai.dto.response.PageDtos.PageLimits;
import com.learnai.dto.response.PageDtos.PageLimitsShort;
import com.learnai.dto.response.PageDtos.PageProposalDto;
import com.learnai.dto.response.PageDtos.PageSaveResult;
import com.learnai.dto.response.PageDtos.PageSummaryDto;
import com.learnai.dto.response.PageDtos.PageVersionDto;
import com.learnai.dto.response.PageDtos.PageVersionSummaryDto;
import com.learnai.dto.response.PageDtos.Part;
import com.learnai.dto.response.PageDtos.Progress;
import com.learnai.dto.response.PageDtos.VersionResult;
import com.learnai.dto.response.PageResponse;
import com.learnai.entity.Chat;
import com.learnai.entity.Document;
import com.learnai.entity.PageDoc;
import com.learnai.entity.PageProposal;
import com.learnai.entity.PageVersion;
import com.learnai.entity.Message;
import com.learnai.entity.enums.MessageRole;
import com.learnai.entity.enums.MessageStatus;
import com.learnai.entity.enums.PageOrigin;
import com.learnai.entity.enums.PageTitleSource;
import com.learnai.entity.enums.PageVersionReason;
import com.learnai.entity.enums.ProposalJoin;
import com.learnai.entity.enums.ProposalKind;
import com.learnai.entity.enums.ProposalStatus;
import com.learnai.entity.enums.TurnStatus;
import com.learnai.exception.ApiException;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.DocumentRepository;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.repository.MessageRepository;
import com.learnai.repository.PageDocRepository;
import com.learnai.repository.PageProposalRepository;
import com.learnai.repository.PageVersionRepository;
import com.learnai.service.PageService;
import com.learnai.service.StorageUsage;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.JsonNodeFactory;
import tools.jackson.databind.node.ObjectNode;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

/** API_CONTRACT §6.13: pages, saves with a revision, versions and limits. Turns come in stage 2. */
@Service
@RequiredArgsConstructor
public class PageServiceImpl implements PageService {

    static final int MAX_TITLE = 200;
    static final int MAX_LABEL = 80;
    static final int MAX_SOURCES = 50;
    static final String DEFAULT_TITLE = "Untitled";
    static final Set<TurnStatus> OPEN = EnumSet.of(TurnStatus.PREPARING, TurnStatus.AWAITING_APPROVAL,
            TurnStatus.READY, TurnStatus.GENERATING, TurnStatus.FINALIZING);
    private static final String PDF = "application/pdf";
    private static final List<String> IMPORTABLE = List.of(
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "text/plain", "text/markdown");

    private final PageDocRepository pages;
    private final PageVersionRepository versions;
    private final PageProposalRepository proposals;
    private final ChatRepository chats;
    private final DocumentRepository documents;
    private final MessageRepository messages;
    private final HarnessTurnRepository turns;
    private final PagesProperties limits;

    // ------------------------------------------------------------------ list, get, limits

    @Override
    @Transactional(readOnly = true)
    public PageResponse<PageSummaryDto> list(UUID userId, String q, UUID chatId, Collection<PageOrigin> origins,
                                             int page, int size) {
        PageRequest pr = PageRequest.of(Math.max(0, page), Math.clamp(size, 1, 100));
        String pattern = likePattern(q);
        Collection<PageOrigin> o = origins == null || origins.isEmpty() ? EnumSet.allOf(PageOrigin.class) : origins;
        var rows = chatId == null
                ? pages.list(userId, pattern, o, OPEN, pr)
                : pages.listForChat(userId, chatId, pattern, o, OPEN, pr);
        return PageResponse.of(rows, PageServiceImpl::summary);
    }

    @Override
    @Transactional(readOnly = true)
    public PageDto get(UUID userId, UUID pageId) {
        return dto(owned(userId, pageId));
    }

    @Override
    public PageLimits limits(UUID userId) {
        return new PageLimits(limits.maxContentBytes(), limits.maxPerUser(), limits.maxVersions(),
                limits.maxPendingProposals(), null);
    }

    @Override
    @Transactional(readOnly = true)
    public boolean canCreate(UUID userId) {
        return pages.countByUserId(userId) < limits.maxPerUser() && storageUsed(userId) < limits.quotaBytes();
    }

    // ------------------------------------------------------------------ create

    @Override
    @Transactional
    public PageDto create(UUID userId, PageRequests.CreatePage r) {
        String title = r.title() == null ? null : title(r.title());
        String content = r.content() == null ? "" : r.content();
        checkContent(content);
        JsonNode sources = sources(r.sources());
        Integer words = wordCount(r.wordCount());
        pages.lockUser(userId);
        if (r.chatId() != null) {
            chats.findByIdAndUserId(r.chatId(), userId).orElseThrow(() -> ApiException.notFound("chat"));
        }

        PageDoc.PageDocBuilder b = PageDoc.builder().userId(userId).chatId(r.chatId());
        PageTitleSource titleSource = title == null ? PageTitleSource.DEFAULT : PageTitleSource.USER;
        if (r.copyOf() != null) {
            PageDoc src = owned(userId, r.copyOf());
            b.origin(PageOrigin.COPY);
            content = src.getContent();
            if (title == null) {
                title = cut(src.getTitle() + " (copy)", MAX_TITLE);
                titleSource = src.getTitleSource();
            }
            if (sources == null) sources = src.getSources().deepCopy();
            if (words == null) words = src.getWordCount();
        } else if (r.translationOf() != null) {
            owned(userId, r.translationOf());
            b.origin(PageOrigin.TRANSLATION);
        } else if (r.sourceDocumentId() != null) {
            Document d = documents.findByIdAndUserId(r.sourceDocumentId(), userId)
                    .orElseThrow(() -> ApiException.notFound("document"));
            if (PDF.equals(d.getMime())) {
                throw new ApiException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "UNSUPPORTED_MEDIA_TYPE",
                        "A PDF cannot be opened as a page.", Map.of("allowed", IMPORTABLE));
            }
            b.origin(PageOrigin.IMPORT).sourceDocumentId(d.getId()).sourceFilename(d.getFilename());
        } else if (r.sourceMessageId() != null) {
            messages.findById(r.sourceMessageId())
                    .filter(m -> chats.findByIdAndUserId(m.getChatId(), userId).isPresent())
                    .orElseThrow(() -> ApiException.notFound("message"));
            b.origin(PageOrigin.MESSAGE).sourceMessageId(r.sourceMessageId());
        } else {
            b.origin(PageOrigin.BLANK);
        }

        int bytes = utf8(content);
        if (pages.countByUserId(userId) >= limits.maxPerUser()) throw quotaFull("pages", limits.maxPerUser());
        Ctx c = new Ctx(storageUsed(userId));
        if (c.used + bytes > limits.quotaBytes()) throw quotaFull("pageStorage", limits.quotaBytes());
        c.used += bytes;

        PageDoc p = b.title(title == null ? DEFAULT_TITLE : title).titleSource(titleSource)
                .content(content).contentBytes(bytes).wordCount(words == null ? roughWords(content) : words)
                .sources(sources == null ? JsonNodeFactory.instance.arrayNode() : sources)
                .updatedAt(c.stamp()).build();
        p = pages.saveAndFlush(p);
        if (p.getOrigin() == PageOrigin.IMPORT) snapshot(p, PageVersionReason.IMPORT, null, null, c, false);
        return dto(p);
    }

    @Override
    @Transactional
    public UUID createForChat(UUID userId, UUID chatId, JsonNode plan, String request) {
        pages.lockUser(userId);
        if (pages.countByUserId(userId) >= limits.maxPerUser()) throw quotaFull("pages", limits.maxPerUser());
        if (storageUsed(userId) >= limits.quotaBytes()) throw quotaFull("pageStorage", limits.quotaBytes());
        String topic = plan == null ? "" : plan.path("topic").asString("").strip();
        Instant now = Instant.now();
        ObjectNode writing = newWriting(request == null ? "" : request, plan, now);
        PageDoc p = PageDoc.builder().userId(userId).chatId(chatId).origin(PageOrigin.CHAT)
                .title(topic.isEmpty() ? DEFAULT_TITLE : cut(topic, MAX_TITLE)).titleSource(PageTitleSource.DEFAULT)
                .content("").contentBytes(0).wordCount(0).sources(JsonNodeFactory.instance.arrayNode())
                .writing(writing).updatedAt(now).build();
        return pages.saveAndFlush(p).getId();
    }

    @Override
    @Transactional
    public UUID createFromMessage(UUID userId, UUID chatId, UUID messageId, String title) {
        Message m = messageId == null ? null : messages.findById(messageId).orElse(null);
        if (m == null || !m.getChatId().equals(chatId) || m.getRole() != MessageRole.ASSISTANT
                || (m.getStatus() != MessageStatus.COMPLETE && m.getStatus() != MessageStatus.STOPPED)) {
            throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "INTERNAL_ERROR",
                    "That answer can't be opened as a page.");
        }
        chats.findByIdAndUserId(chatId, userId).orElseThrow(() -> ApiException.notFound("chat"));
        String content = m.getOriginalContent() != null && !m.getOriginalContent().isBlank()
                ? m.getOriginalContent() : m.getContent();
        checkContent(content);
        pages.lockUser(userId);
        int bytes = utf8(content);
        if (pages.countByUserId(userId) >= limits.maxPerUser()) throw quotaFull("pages", limits.maxPerUser());
        Ctx c = new Ctx(storageUsed(userId));
        if (c.used + bytes > limits.quotaBytes()) throw quotaFull("pageStorage", limits.quotaBytes());
        String t = title == null ? "" : title.strip();
        PageDoc p = PageDoc.builder().userId(userId).chatId(chatId).origin(PageOrigin.MESSAGE).sourceMessageId(m.getId())
                .title(t.isEmpty() ? DEFAULT_TITLE : cut(t, MAX_TITLE)).titleSource(PageTitleSource.DEFAULT)
                .content(content).contentBytes(bytes).wordCount(roughWords(content))
                .sources(messageSources(m.getMeta() == null ? null : m.getMeta().path("sources")))
                .updatedAt(c.stamp()).build();
        return pages.saveAndFlush(p).getId();
    }

    @Override
    @Transactional
    public UUID createFromChat(UUID userId, UUID chatId, UUID userMessageId, String title) {
        chats.findByIdAndUserId(chatId, userId).orElseThrow(() -> ApiException.notFound("chat"));
        Map<UUID, Message> byId = new HashMap<>();
        for (Message m : messages.findByChatIdOrderByCreatedAtAsc(chatId,
                org.springframework.data.domain.Limit.of(ChatServiceImpl.MAX_MESSAGES))) {
            byId.put(m.getId(), m);
        }
        List<Message> path = new ArrayList<>();
        Message at = userMessageId == null ? null : byId.get(userMessageId);
        Set<UUID> seen = new HashSet<>();
        for (Message m = at == null ? null : byId.get(at.getParentId()); m != null && seen.add(m.getId());
             m = m.getParentId() == null ? null : byId.get(m.getParentId())) {
            path.add(m);
        }
        java.util.Collections.reverse(path);
        List<ChatPage.Answer> answers = ChatPage.answers(path);
        if (answers.isEmpty()) {
            throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "INTERNAL_ERROR",
                    "There is no answer in this chat to put in a page.");
        }
        if (answers.size() == 1) return createFromMessage(userId, chatId, answers.getFirst().answer().getId(), title);
        ChatPage.Built built = ChatPage.build(answers, limits.maxContentBytes(), ChatPage.khmer(at.getContent()));
        String content = built.content();
        checkContent(content);
        pages.lockUser(userId);
        int bytes = utf8(content);
        if (pages.countByUserId(userId) >= limits.maxPerUser()) throw quotaFull("pages", limits.maxPerUser());
        Ctx c = new Ctx(storageUsed(userId));
        if (c.used + bytes > limits.quotaBytes()) throw quotaFull("pageStorage", limits.quotaBytes());
        String t = title == null ? "" : title.strip();
        PageDoc p = PageDoc.builder().userId(userId).chatId(chatId).origin(PageOrigin.MESSAGE)
                .sourceMessageId(built.lastAnswerId()).title(t.isEmpty() ? DEFAULT_TITLE : cut(t, MAX_TITLE))
                .titleSource(PageTitleSource.DEFAULT).content(content).contentBytes(bytes)
                .wordCount(roughWords(content)).sources(built.sources()).updatedAt(c.stamp()).build();
        return pages.saveAndFlush(p).getId();
    }

    /** MessageMeta.sources as PageSource[]: entries that do not fit the page shape are left out (never an error). */
    static ArrayNode messageSources(JsonNode in) {
        ArrayNode out = JsonNodeFactory.instance.arrayNode();
        if (in == null || !in.isArray()) return out;
        Set<Integer> numbers = new HashSet<>();
        for (JsonNode s : in) {
            if (out.size() >= MAX_SOURCES) break;
            JsonNode n = s.path("n");
            String kind = s.path("kind").asString("");
            if (!n.isIntegralNumber() || n.intValue() < 1 || n.intValue() > 999 || !numbers.add(n.intValue())
                    || !(kind.equals("WEB") || kind.equals("DOC"))) {
                continue;
            }
            ObjectNode o = out.addObject().put("n", n.intValue()).put("kind", kind)
                    .put("title", cut(s.path("title").asString(""), 500));
            if (isHttpUrl(s.path("url"))) o.put("url", s.get("url").asString()); else o.putNull("url");
            if (isUuid(s.path("documentId"))) o.put("documentId", s.get("documentId").asString());
            else o.putNull("documentId");
        }
        return out;
    }

    @Override
    @Transactional(readOnly = true)
    public boolean aiBusy(UUID userId, UUID pageId) {
        owned(userId, pageId);
        return aiBusy(pageId);
    }

    @Override
    @Transactional
    public PageDto startWriting(UUID userId, UUID pageId, String request, JsonNode plan) {
        PageDoc p = locked(userId, pageId);
        if (aiBusy(pageId)) throw busy();
        p.setWriting(newWriting(request, plan, Instant.now()));
        return dto(pages.saveAndFlush(p));
    }

    @Override
    @Transactional
    public PageDto editWriting(UUID userId, UUID pageId, PageRequests.EditWriting r) {
        PageDoc p = locked(userId, pageId);
        if (Boolean.TRUE.equals(r.clear())) {
            p.setWriting(null);
            return dto(pages.saveAndFlush(p));
        }
        if (p.getWriting() == null || !p.getWriting().isObject()) throw noPlan();
        ObjectNode writing = (ObjectNode) p.getWriting().deepCopy();
        if (Boolean.TRUE.equals(r.useTemplate())) {
            for (JsonNode i : writing.path("items")) writable(i);
            JsonNode template = writing.path("plan").path("template");
            if (!template.isObject()) throw noPlan();
            String title = template.path("title").asString("").strip();
            if (title.isEmpty()) writing.putNull("title");
            else writing.put("title", cut(title, MAX_TITLE));
            ArrayNode items = writing.putArray("items");
            int n = 0;
            for (JsonNode sec : template.path("sections")) {
                ObjectNode item = items.addObject().put("id", "s" + (++n)).put("title", sec.path("title").asString(""))
                        .put("brief", sec.path("brief").asString(""));
                item.set("points", sec.path("points").isArray() ? sec.get("points").deepCopy()
                        : JsonNodeFactory.instance.arrayNode());
                item.put("status", "EMPTY").putNull("gist");
            }
        }
        if (r.skip() != null) {
            for (String id : r.skip()) writable(outlineItem(writing, id)).put("status", "SKIPPED");
        }
        if (r.rename() != null) {
            for (PageRequests.Rename x : r.rename()) {
                String title = x.title().strip();
                int n = title.codePointCount(0, title.length());
                if (n < 1 || n > 120) throw ApiException.validation("rename.title", "A section title is 1–120 characters.");
                writable(outlineItem(writing, x.id())).put("title", title);
            }
        }
        p.setWriting(writing);
        return dto(pages.saveAndFlush(p));
    }

    @Override
    @Transactional(readOnly = true)
    public void checkReview(UUID userId, UUID pageId, UUID groupId) {
        owned(userId, pageId);
        if (!reviewFree(pageId, groupId)) throw review();
    }

    @Override
    @Transactional
    public PageProposalDto insertTranslation(UUID userId, UUID pageId, UUID groupId, JsonNode anchor, JsonNode part,
                                             String text) {
        PageDoc p = locked(userId, pageId);
        if (!reviewFree(pageId, groupId)) throw review();
        PageProposal x = PageProposal.builder().pageId(p.getId()).userId(userId).groupId(groupId)
                .kind(ProposalKind.TRANSLATE).anchor(anchor.deepCopy())
                .partIndex(part == null ? null : (short) part.path("index").asInt())
                .partTotal(part == null ? null : (short) part.path("total").asInt())
                .text(text).joinMode(anchor.path("inline").asBoolean(false) ? ProposalJoin.INLINE : ProposalJoin.BLOCK)
                .autoAccept(false)
                .warnings(JsonNodeFactory.instance.arrayNode().add("MACHINE_TRANSLATED"))
                .build();
        return proposal(proposals.saveAndFlush(x));
    }

    /** R3: no PENDING proposal of another group, and fewer than the maximum in this one. */
    private boolean reviewFree(UUID pageId, UUID groupId) {
        return !proposals.existsByPageIdAndStatusAndGroupIdNot(pageId, ProposalStatus.PENDING, groupId)
                && proposals.countByPageIdAndGroupIdAndStatus(pageId, groupId, ProposalStatus.PENDING)
                < limits.maxPendingProposals();
    }

    private static ApiException review() {
        return new ApiException(HttpStatus.CONFLICT, "CONFLICT", "Accept or reject Lumen's suggestions first.",
                Map.of("currentState", "REVIEW"));
    }

    /** PageWriting {request, plan, title:null, items, startedAt}; a single plan gets one item s1 (§6.13). */
    static ObjectNode newWriting(String request, JsonNode plan, Instant now) {
        ObjectNode writing = JsonNodeFactory.instance.objectNode().put("request", request);
        writing.set("plan", plan == null ? JsonNodeFactory.instance.nullNode() : plan.deepCopy());
        writing.putNull("title");
        ArrayNode items = writing.putArray("items");
        if (plan != null && plan.path("single").asBoolean(false)) {
            ObjectNode one = items.addObject().put("id", "s1").put("title", "").put("brief", cut(request, 500));
            one.putArray("points");
            one.put("status", "EMPTY").putNull("gist");
        }
        writing.put("startedAt", now.toString());
        return writing;
    }

    private static ObjectNode outlineItem(JsonNode writing, String id) {
        for (JsonNode i : writing.path("items")) {
            if (id.equals(i.path("id").asString("")) && i instanceof ObjectNode o) return o;
        }
        throw ApiException.validation("id", "No outline section has the id " + cut(id, 20) + ".");
    }

    private static ObjectNode writable(JsonNode item) {
        String status = item.path("status").asString("");
        if (!"EMPTY".equals(status) && !"FAILED".equals(status)) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This section is already written or skipped.",
                    Map.of("currentState", status));
        }
        return (ObjectNode) item;
    }

    private static ApiException noPlan() {
        return new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This page has no outline.",
                Map.of("currentState", "NO_PLAN"));
    }

    private static ApiException busy() {
        return new ApiException(HttpStatus.CONFLICT, "CONFLICT", "Lumen is still writing on this page.",
                Map.of("currentState", "AI_BUSY"));
    }

    // ------------------------------------------------------------------ save (save rules 1-8)

    @Override
    @Transactional
    public PageSaveResult save(UUID userId, UUID pageId, PageRequests.SavePage r) {
        boolean edits = r.title() != null || r.content() != null;
        String title = r.title() == null ? null : title(r.title());
        if (r.titleSource() == PageTitleSource.DEFAULT) {
            throw ApiException.validation("titleSource", "titleSource must be AI or USER.");
        }
        if (r.content() != null) checkContent(r.content());
        JsonNode sources = sources(r.sources());
        Integer words = wordCount(r.wordCount());
        List<PageRequests.Resolve> resolve = r.resolve() == null ? List.of() : r.resolve();
        Set<UUID> ids = new LinkedHashSet<>();
        for (PageRequests.Resolve x : resolve) {
            if (x.outcome() == ProposalStatus.PENDING) {
                throw ApiException.validation("resolve", "outcome must be ACCEPTED, REJECTED or STALE.");
            }
            if (!ids.add(x.id())) throw ApiException.validation("resolve", "Each proposal may appear once.");
        }
        if (edits && r.expectedRevision() == null) {
            throw ApiException.validation("expectedRevision", "expectedRevision is required to change a page.");
        }

        PageDoc p = locked(userId, pageId);
        boolean force = Boolean.TRUE.equals(r.force());
        if (edits && !force && p.getRevision() != r.expectedRevision()) throw stale(p);

        // Rule 3: check every decision before anything is written.
        Map<UUID, PageProposal> found = ids.isEmpty() ? Map.of()
                : proposals.findByPageIdAndIdIn(pageId, ids).stream()
                        .collect(Collectors.toMap(PageProposal::getId, Function.identity()));
        if (found.size() != ids.size()) throw ApiException.notFound("proposal");
        List<PageProposal> decided = new ArrayList<>();
        List<PageProposal> dropped = new ArrayList<>();
        Set<UUID> beforeAi = new LinkedHashSet<>();
        for (PageRequests.Resolve x : resolve) {
            PageProposal pr = found.get(x.id());
            if (pr.getStatus() == x.outcome()) continue;
            if (!canMove(pr.getStatus(), x.outcome())) {
                throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This proposal was already decided.",
                        Map.of("currentState", "RESOLVED"));
            }
            if (x.outcome() == ProposalStatus.ACCEPTED) {
                if (r.content() == null) {
                    throw ApiException.validation("content", "Accepting a proposal needs the new content.");
                }
                if (!pr.isAutoAccept()) beforeAi.add(pr.getGroupId());
            }
            if (pr.getStatus() == ProposalStatus.PENDING && x.outcome() != ProposalStatus.ACCEPTED) dropped.add(pr);
            pr.setStatus(x.outcome());
            decided.add(pr);
        }

        String newTitle = title != null ? title : p.getTitle();
        String newContent = r.content() != null ? r.content() : p.getContent();
        boolean contentChanged = !newContent.equals(p.getContent());
        boolean changed = contentChanged || !newTitle.equals(p.getTitle());
        int newBytes = contentChanged ? utf8(newContent) : p.getContentBytes();

        Ctx c = new Ctx(storageUsed(userId));
        makeRoom(p, c, newBytes);                                                        // rule 5
        if (force && edits) snapshot(p, PageVersionReason.CONFLICT, null, null, c, true); // rule 2
        for (UUID group : beforeAi) {                                                    // rule 3
            if (!versions.existsByPageIdAndGroupIdAndReason(pageId, group, PageVersionReason.BEFORE_AI)) {
                snapshot(p, PageVersionReason.BEFORE_AI, group, null, c, false);
            }
        }
        if (contentChanged && autoDue(p, c.now)) snapshot(p, PageVersionReason.AUTO, null, null, c, true); // rule 6

        Instant now = c.stamp();
        for (PageProposal pr : decided) pr.setResolvedAt(now);
        proposals.saveAll(decided);
        reopenItems(p, dropped);
        if (title != null) p.setTitleSource(r.titleSource() != null ? r.titleSource() : PageTitleSource.USER);
        if (changed) {                                                                   // rule 7
            p.setTitle(newTitle);
            p.setContent(newContent);
            p.setContentBytes(newBytes);
            p.setRevision(p.getRevision() + 1);
            p.setUpdatedAt(now);
        }
        if (words != null) p.setWordCount(words);
        else if (contentChanged) p.setWordCount(roughWords(newContent));
        if (sources != null && !sources.equals(p.getSources())) {
            p.setSources(sources);
            p.setUpdatedAt(now);
        }
        p = pages.saveAndFlush(p);
        return new PageSaveResult(p.getId(), p.getRevision(), p.getContentBytes(), p.getUpdatedAt(),
                c.versionCreated, c.historyFull);
    }

    /**
     * A pending outline section that is rejected or goes stale was never written into the page: its item goes back
     * from READY to EMPTY, so it can be written or skipped again. Only proposals that were PENDING are passed in (a
     * STALE one rejected later already reopened its item, which may be READY again from a newer section).
     */
    static void reopenItems(PageDoc p, List<PageProposal> dropped) {
        if (p.getWriting() == null || !p.getWriting().isObject()) return;
        ObjectNode writing = null;
        for (PageProposal pr : dropped) {
            if (!pr.isAutoAccept() || pr.getSectionId() == null) continue;
            if (writing == null) writing = (ObjectNode) p.getWriting().deepCopy();
            ObjectNode item = null;
            for (JsonNode i : writing.path("items")) {
                if (pr.getSectionId().equals(i.path("id").asString("")) && i instanceof ObjectNode o) item = o;
            }
            if (item == null || !"READY".equals(item.path("status").asString(""))) continue;
            item.put("status", "EMPTY");
            item.putNull("gist");
        }
        if (writing != null && !writing.equals(p.getWriting())) p.setWriting(writing);
    }

    /** Rule 3: PENDING may go to any outcome; STALE only to REJECTED. */
    static boolean canMove(ProposalStatus from, ProposalStatus to) {
        return from == ProposalStatus.PENDING || (from == ProposalStatus.STALE && to == ProposalStatus.REJECTED);
    }

    // ------------------------------------------------------------------ delete

    @Override
    @Transactional
    public void delete(UUID userId, UUID pageId, Long expectedRevision) {
        PageDoc p = locked(userId, pageId);
        if (expectedRevision != null && expectedRevision != p.getRevision()) throw stale(p);
        turns.clearPageText(pageId); // §6.13 Retention: the page text kept in its turns goes with the page
        pages.delete(p); // versions and proposals cascade in the database
    }

    // ------------------------------------------------------------------ versions

    @Override
    @Transactional(readOnly = true)
    public PageResponse<PageVersionSummaryDto> versions(UUID userId, UUID pageId, int page, int size) {
        owned(userId, pageId);
        PageRequest pr = PageRequest.of(Math.max(0, page), Math.clamp(size, 1, 100));
        return PageResponse.of(versions.findByPageIdOrderByCreatedAtDescRevisionDesc(pageId, pr),
                PageServiceImpl::versionSummary);
    }

    @Override
    @Transactional(readOnly = true)
    public PageVersionDto version(UUID userId, UUID pageId, UUID versionId) {
        owned(userId, pageId);
        PageVersion v = versions.findByIdAndPageId(versionId, pageId)
                .orElseThrow(() -> ApiException.notFound("version"));
        return new PageVersionDto(v.getId(), v.getPageId(), v.getRevision(), v.getTitle(), v.getContentBytes(),
                v.getReason(), v.getLabel(), v.getCreatedAt(), v.getContent());
    }

    @Override
    @Transactional
    public VersionResult createVersion(UUID userId, UUID pageId, PageRequests.CreateVersion r) {
        PageVersionReason reason = r.reason() == null ? PageVersionReason.MANUAL : r.reason();
        if (reason != PageVersionReason.MANUAL && reason != PageVersionReason.AI_WRITE) {
            throw ApiException.validation("reason", "reason must be MANUAL or AI_WRITE.");
        }
        String label = r.label() == null || r.label().isBlank() ? null : r.label().strip();
        if (label != null && label.codePointCount(0, label.length()) > MAX_LABEL) {
            throw ApiException.validation("label", "A label has at most 80 characters.");
        }
        String title = r.title() == null ? null : title(r.title());
        if (r.content() != null) checkContent(r.content());

        PageDoc p = locked(userId, pageId);
        Ctx c = new Ctx(storageUsed(userId));
        if (r.content() != null) {
            // The caller's copy (a save that lost a conflict): stored as CONFLICT, the page stays as it is.
            int bytes = utf8(r.content());
            if (c.used + bytes > limits.quotaBytes()) throw quotaFull("pageStorage", limits.quotaBytes());
            PageVersion v = write(p, PageVersionReason.CONFLICT, title != null ? title : p.getTitle(),
                    r.content(), bytes, label, null, c);
            return new VersionResult(entitySummary(v), true);
        }
        PageVersion same = newestSnapshotOf(p);
        if (same != null) {
            // Already stored: an automatic copy becomes the kept one, so pruning does not take it first.
            if (same.getReason() == PageVersionReason.AUTO) {
                same.setReason(reason);
                if (label != null) same.setLabel(label);
                versions.save(same);
            }
            return new VersionResult(entitySummary(same), false);
        }
        if (c.used + p.getContentBytes() > limits.quotaBytes()) {
            freeAutoVersions(p.getId(), c, p.getContentBytes());
            if (c.used + p.getContentBytes() > limits.quotaBytes()) {
                throw quotaFull("pageStorage", limits.quotaBytes());
            }
        }
        PageVersion v = write(p, reason, p.getTitle(), p.getContent(), p.getContentBytes(), label, null, c);
        return new VersionResult(entitySummary(v), true);
    }

    @Override
    @Transactional
    public PageDto restore(UUID userId, UUID pageId, UUID versionId, PageRequests.Restore r) {
        PageDoc p = locked(userId, pageId);
        if (p.getRevision() != r.expectedRevision()) throw stale(p);
        if (aiBusy(pageId)) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "The AI is still writing on this page.",
                    Map.of("currentState", "AI_BUSY"));
        }
        PageVersion v = versions.findByIdAndPageId(versionId, pageId)
                .orElseThrow(() -> ApiException.notFound("version"));
        Ctx c = new Ctx(storageUsed(userId));
        makeRoom(p, c, v.getContentBytes());
        snapshot(p, PageVersionReason.BEFORE_RESTORE, null, null, c, true);
        p.setTitle(v.getTitle());
        p.setContent(v.getContent());
        p.setContentBytes(v.getContentBytes());
        p.setWordCount(roughWords(v.getContent()));
        p.setRevision(p.getRevision() + 1);
        p.setUpdatedAt(c.stamp());
        reopenItems(p, proposals.findByPageIdAndStatusInOrderByCreatedAtAsc(pageId, List.of(ProposalStatus.PENDING)));
        p = pages.saveAndFlush(p);
        proposals.markPendingStale(pageId);
        return dto(p);
    }

    // ------------------------------------------------------------------ versions: writing and pruning

    /** Running numbers of one request: account storage, version flags and a strictly rising clock. */
    static final class Ctx {
        long used;
        boolean versionCreated;
        boolean historyFull;
        final Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
        private Instant last;

        Ctx(long used) {
            this.used = used;
        }

        /** Each call is later than the one before (the database keeps microseconds), so versions keep their order. */
        Instant stamp() {
            Instant t = Instant.now().truncatedTo(ChronoUnit.MICROS);
            if (last != null && !t.isAfter(last)) t = last.plus(1, ChronoUnit.MICROS);
            last = t;
            return t;
        }
    }

    /**
     * Saves the current title and content of the page as a version. A version that does not fit the account's page
     * storage is skipped and the answer says {@code historyFull} (rule 6: a save never fails because of a version);
     * non-AUTO versions first make room by deleting this page's oldest AUTO versions. With {@code dedupe}, nothing is
     * written when the newest version already holds the current revision and text (rule 8).
     */
    void snapshot(PageDoc p, PageVersionReason reason, UUID groupId, String label, Ctx c, boolean dedupe) {
        if (dedupe && newestSnapshotOf(p) != null) return;
        int bytes = p.getContentBytes();
        if (c.used + bytes > limits.quotaBytes() && reason != PageVersionReason.AUTO) {
            freeAutoVersions(p.getId(), c, bytes);
        }
        if (c.used + bytes > limits.quotaBytes()) {
            c.historyFull = true;
            return;
        }
        write(p, reason, p.getTitle(), p.getContent(), bytes, label, groupId, c);
    }

    private PageVersion write(PageDoc p, PageVersionReason reason, String title, String content, int bytes,
                              String label, UUID groupId, Ctx c) {
        PageVersion v = versions.saveAndFlush(PageVersion.builder().pageId(p.getId()).userId(p.getUserId())
                .revision(p.getRevision()).title(title).content(content).contentBytes(bytes).reason(reason)
                .label(label).groupId(groupId).createdAt(c.stamp()).build());
        c.used += bytes;
        c.versionCreated = true;
        prune(p.getId(), c);
        return v;
    }

    /** The newest version when it holds the page's current revision, title and content; else null. */
    private PageVersion newestSnapshotOf(PageDoc p) {
        return versions.findFirstByPageIdOrderByCreatedAtDescRevisionDesc(p.getId())
                .filter(s -> s.getRevision() == p.getRevision())
                .flatMap(s -> versions.findById(s.getId()))
                .filter(v -> v.getTitle().equals(p.getTitle()) && v.getContent().equals(p.getContent()))
                .orElse(null);
    }

    /** Rule 6: the newest version (or the page's creation) is at least {@code auto-snapshot-minutes} old. */
    private boolean autoDue(PageDoc p, Instant now) {
        Instant last = versions.findFirstByPageIdOrderByCreatedAtDescRevisionDesc(p.getId())
                .map(PageVersionRepository.Summary::getCreatedAt).orElse(p.getCreatedAt());
        return last == null || !last.isAfter(now.minus(Duration.ofMinutes(limits.autoSnapshotMinutes())));
    }

    /** Rule 8: at most {@code max-versions} per page. */
    private void prune(UUID pageId, Ctx c) {
        List<PageVersionRepository.Summary> all = versions.findByPageIdOrderByCreatedAtAscRevisionAsc(pageId);
        Map<UUID, Integer> size = new HashMap<>();
        for (var s : all) size.put(s.getId(), s.getContentBytes());
        for (UUID id : toPrune(all, limits.maxVersions())) {
            versions.deleteById(id);
            c.used -= size.get(id);
        }
        versions.flush();
    }

    /** Rule 8 order: the oldest AUTO, then the oldest that is not MANUAL, then the oldest. Input is oldest first. */
    static List<UUID> toPrune(List<PageVersionRepository.Summary> oldestFirst, int max) {
        List<PageVersionRepository.Summary> left = new ArrayList<>(oldestFirst);
        List<UUID> out = new ArrayList<>();
        while (left.size() > max) {
            var pick = left.stream().filter(s -> s.getReason() == PageVersionReason.AUTO).findFirst()
                    .or(() -> left.stream().filter(s -> s.getReason() != PageVersionReason.MANUAL).findFirst())
                    .orElse(left.getFirst());
            left.remove(pick);
            out.add(pick.getId());
        }
        return out;
    }

    /** Rule 5: a save that makes the page bigger must fit the account; this page's oldest AUTO versions go first. */
    private void makeRoom(PageDoc p, Ctx c, int newBytes) {
        long delta = (long) newBytes - p.getContentBytes();
        if (delta > 0 && c.used + delta > limits.quotaBytes()) {
            freeAutoVersions(p.getId(), c, delta);
            if (c.used + delta > limits.quotaBytes()) throw quotaFull("pageStorage", limits.quotaBytes());
        }
        c.used += delta;
    }

    private void freeAutoVersions(UUID pageId, Ctx c, long needed) {
        for (var s : versions.findByPageIdOrderByCreatedAtAscRevisionAsc(pageId)) {
            if (c.used + needed <= limits.quotaBytes()) break;
            if (s.getReason() != PageVersionReason.AUTO) continue;
            versions.deleteById(s.getId());
            c.used -= s.getContentBytes();
        }
        versions.flush();
    }

    private long storageUsed(UUID userId) {
        return StorageUsage.pageTextBytes(pages, versions, userId);
    }

    // ------------------------------------------------------------------ checks

    /** Rule 4: trimmed, 1 to 200 characters. */
    static String title(String raw) {
        String t = raw.strip();
        if (t.isEmpty()) throw ApiException.validation("title", "Title must not be empty.");
        if (t.codePointCount(0, t.length()) > MAX_TITLE) {
            throw ApiException.validation("title", "A title has at most 200 characters.");
        }
        if (t.indexOf('\0') >= 0) throw ApiException.validation("title", "Title must not contain a NUL character.");
        return t;
    }

    /** Rule 5: no NUL character, at most the page limit in UTF-8 bytes. */
    void checkContent(String content) {
        if (content.indexOf('\0') >= 0) {
            throw ApiException.validation("content", "Content must not contain a NUL character.");
        }
        int bytes = utf8(content);
        if (bytes > limits.maxContentBytes()) {
            throw new ApiException(HttpStatus.PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE", "This page is too long.",
                    Map.of("maxBytes", limits.maxContentBytes(), "bytes", bytes));
        }
    }

    private static Integer wordCount(Integer n) {
        if (n != null && n < 0) throw ApiException.validation("wordCount", "wordCount must not be negative.");
        return n;
    }

    /** PageSource[]: at most 50, each {n, kind WEB|DOC, title, url (http/https) or null, documentId or null}. */
    static JsonNode sources(JsonNode in) {
        if (in == null || in.isNull()) return null;
        if (!in.isArray()) throw ApiException.validation("sources", "sources must be a list.");
        if (in.size() > MAX_SOURCES) throw ApiException.validation("sources", "At most 50 sources.");
        ArrayNode out = JsonNodeFactory.instance.arrayNode();
        Set<Integer> numbers = new HashSet<>();
        for (JsonNode s : in) {
            JsonNode n = s.path("n");
            String kind = s.path("kind").isString() ? s.path("kind").asString() : "";
            JsonNode url = s.path("url");
            JsonNode doc = s.path("documentId");
            boolean ok = s.isObject() && n.isIntegralNumber() && n.intValue() >= 1 && n.intValue() <= 999
                    && numbers.add(n.intValue()) && (kind.equals("WEB") || kind.equals("DOC"))
                    && s.path("title").isString() && s.path("title").asString().length() <= 500
                    && (url.isMissingNode() || url.isNull() || isHttpUrl(url))
                    && (doc.isMissingNode() || doc.isNull() || isUuid(doc));
            if (!ok) throw ApiException.validation("sources", "Each source needs n, kind, title, url and documentId.");
            ObjectNode o = out.addObject().put("n", n.intValue()).put("kind", kind)
                    .put("title", s.path("title").asString());
            if (url.isString()) o.put("url", url.asString()); else o.putNull("url");
            if (doc.isString()) o.put("documentId", doc.asString()); else o.putNull("documentId");
        }
        return out;
    }

    private static boolean isHttpUrl(JsonNode url) {
        if (!url.isString() || url.asString().length() > 2048) return false;
        String u = url.asString().toLowerCase(Locale.ROOT);
        return u.startsWith("https://") || u.startsWith("http://");
    }

    private static boolean isUuid(JsonNode id) {
        if (!id.isString()) return false;
        try {
            UUID.fromString(id.asString());
            return true;
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    /** {@code q}: case-insensitive title substring; '%', '_' and the escape character itself are literal. */
    static String likePattern(String q) {
        if (q == null || q.isBlank()) return "%";
        String s = q.strip().toLowerCase(Locale.ROOT).replace("!", "!!").replace("%", "!%").replace("_", "!_");
        return "%" + s + "%";
    }

    static int utf8(String s) {
        return s.getBytes(StandardCharsets.UTF_8).length;
    }

    /** Fallback when the browser sends no word count: whitespace-separated words. */
    static int roughWords(String s) {
        String t = s.strip();
        return t.isEmpty() ? 0 : t.split("\\s+").length;
    }

    static String cut(String s, int maxCodePoints) {
        if (s.codePointCount(0, s.length()) <= maxCodePoints) return s;
        return s.substring(0, s.offsetByCodePoints(0, maxCodePoints)).strip();
    }

    private static ApiException stale(PageDoc p) {
        return new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This page was changed somewhere else.",
                Map.of("currentState", "STALE", "currentRevision", p.getRevision(),
                        "updatedAt", p.getUpdatedAt().toString()));
    }

    private static ApiException quotaFull(String quota, long limit) {
        String message = quota.equals("pages") ? "You have reached the page limit. Delete a page first."
                : "Your page storage is full. Delete some pages or versions first.";
        return new ApiException(HttpStatus.TOO_MANY_REQUESTS, "QUOTA_EXCEEDED", message,
                Map.of("quota", quota, "limit", limit));
    }

    // ------------------------------------------------------------------ loading and mapping

    private PageDoc owned(UUID userId, UUID pageId) {
        return pages.findByIdAndUserId(pageId, userId).orElseThrow(() -> ApiException.notFound("page"));
    }

    private PageDoc locked(UUID userId, UUID pageId) {
        return pages.findForUpdate(pageId).filter(p -> p.getUserId().equals(userId))
                .orElseThrow(() -> ApiException.notFound("page"));
    }

    private boolean aiBusy(UUID pageId) {
        return !turns.findOpenByLockKey("page:" + pageId).isEmpty();
    }

    PageDto dto(PageDoc p) {
        List<PageProposalDto> list = proposals.findByPageIdAndStatusInOrderByCreatedAtAsc(p.getId(),
                List.of(ProposalStatus.PENDING, ProposalStatus.STALE)).stream().map(PageServiceImpl::proposal).toList();
        long pending = list.stream().filter(x -> x.status() == ProposalStatus.PENDING).count();
        String chatTitle = p.getChatId() == null ? null
                : chats.findById(p.getChatId()).map(Chat::getTitle).orElse(null);
        return new PageDto(p.getId(), p.getTitle(), p.getTitleSource(), p.getOrigin(), p.getChatId(), chatTitle,
                p.getSourceDocumentId(), p.getSourceMessageId(), p.getSourceFilename(), p.getRevision(),
                p.getContentBytes(), p.getWordCount(), pending, progress(p.getWriting()), aiBusy(p.getId()),
                p.getCreatedAt(), p.getUpdatedAt(), p.getContent(), p.getSources(), p.getWriting(), list,
                new PageLimitsShort(limits.maxContentBytes(), limits.maxVersions(), limits.maxPendingProposals()),
                documentCopy(p.getSourceCopyDocumentId(), p.getSourceCopyRevision(), p.getRevision()));
    }

    /** PageDto / PageSummaryDto.documentCopy: null until the page was copied to Documents (or after that copy was deleted). */
    static com.learnai.dto.response.PageDtos.DocumentCopy documentCopy(UUID documentId, Long copied, long revision) {
        return documentId == null || copied == null ? null
                : new com.learnai.dto.response.PageDtos.DocumentCopy(documentId, copied, copied == revision);
    }

    static PageSummaryDto summary(PageDocRepository.SummaryRow r) {
        return new PageSummaryDto(r.getId(), r.getTitle(), r.getTitleSource(), r.getOrigin(), r.getChatId(),
                r.getChatTitle(), r.getSourceDocumentId(), r.getSourceMessageId(), r.getSourceFilename(),
                r.getRevision(), r.getContentBytes(), r.getWordCount(),
                r.getPendingProposals() == null ? 0 : r.getPendingProposals(), progress(r.getWriting()),
                r.getOpenTurns() != null && r.getOpenTurns() > 0, r.getCreatedAt(), r.getUpdatedAt(),
                documentCopy(r.getSourceCopyDocumentId(), r.getSourceCopyRevision(), r.getRevision()));
    }

    /** writingProgress: READY outline items of all items; null when the page has no writing. */
    static Progress progress(JsonNode writing) {
        if (writing == null || writing.isNull() || writing.isMissingNode()) return null;
        JsonNode items = writing.path("items");
        if (!items.isArray()) return new Progress(0, 0);
        int ready = 0;
        for (JsonNode i : items) if ("READY".equals(i.path("status").asString(""))) ready++;
        return new Progress(ready, items.size());
    }

    public static PageProposalDto proposal(PageProposal x) {
        Part part = x.getPartIndex() == null || x.getPartTotal() == null ? null
                : new Part(x.getPartIndex(), x.getPartTotal());
        return new PageProposalDto(x.getId(), x.getPageId(), x.getGroupId(), x.getTurnId(), x.getMessageId(),
                x.getKind(), x.getOp(), x.getTone(), x.getInstruction(), x.getAnchor(), part, x.getSectionId(),
                x.getText(), x.getTitle(), x.getJoinMode(), x.isAutoAccept(), x.getStatus(), x.getWarnings(),
                x.getModel(), x.getCreatedAt(), x.getResolvedAt());
    }

    static PageVersionSummaryDto versionSummary(PageVersionRepository.Summary s) {
        return new PageVersionSummaryDto(s.getId(), s.getPageId(), s.getRevision(), s.getTitle(), s.getContentBytes(),
                s.getReason(), s.getLabel(), s.getCreatedAt());
    }

    private static PageVersionSummaryDto entitySummary(PageVersion v) {
        return new PageVersionSummaryDto(v.getId(), v.getPageId(), v.getRevision(), v.getTitle(), v.getContentBytes(),
                v.getReason(), v.getLabel(), v.getCreatedAt());
    }
}
