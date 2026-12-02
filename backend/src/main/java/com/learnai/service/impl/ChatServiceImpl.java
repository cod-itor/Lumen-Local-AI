package com.learnai.service.impl;

import com.learnai.dto.request.CreateChatRequest;
import com.learnai.dto.request.UpdateChatRequest;
import com.learnai.dto.response.ChatDto;
import com.learnai.dto.response.ChatMessagesResponse;
import com.learnai.dto.response.ChatSearchHitDto;
import com.learnai.dto.response.PageResponse;
import com.learnai.entity.Chat;
import com.learnai.entity.Feedback;
import com.learnai.entity.enums.Tab;
import com.learnai.entity.enums.TitleSource;
import com.learnai.exception.ApiException;
import com.learnai.mapper.MessageMapper;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.MessageRepository;
import com.learnai.service.ChatService;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
public class ChatServiceImpl implements ChatService {

    static final int MAX_MESSAGES = 1000;

    private final ChatRepository chats;
    private final MessageRepository messages;
    private final MessageMapper mapper;
    private final com.learnai.repository.DocumentRepository documents;
    private final com.learnai.repository.ProjectRepository projects;
    private final com.learnai.repository.FeedbackRepository feedback;

    @Override
    @Transactional(readOnly = true)
    public PageResponse<ChatDto> list(UUID userId, Tab tab, String q, UUID projectId, int page, int size) {
        PageRequest pr = PageRequest.of(Math.max(0, page), Math.clamp(size, 1, 100));
        var p = projectId != null
                ? chats.findByUserIdAndTabAndProjectIdOrderByUpdatedAtDesc(userId, tab, projectId, pr)
                : q == null || q.isBlank()
                ? chats.findByUserIdAndTabOrderByUpdatedAtDesc(userId, tab, pr)
                : chats.findByUserIdAndTabAndTitleContainingIgnoreCaseOrderByUpdatedAtDesc(userId, tab, q.trim(), pr);
        return PageResponse.of(p, mapper::toDto);
    }

    static final int MAX_QUERY_CHARS = 200;
    static final int SNIPPET_SIDE = 60;

    @Override
    @Transactional(readOnly = true)
    public PageResponse<ChatSearchHitDto> search(UUID userId, Tab tab, String q, int page, int size) {
        String text = q == null ? "" : q.strip();
        int n = text.codePointCount(0, text.length());
        if (n < 1 || n > MAX_QUERY_CHARS) throw ApiException.validation("q", "q must be 1-200 characters");
        if (text.indexOf('\0') >= 0) throw ApiException.validation("q", "q contains an invalid character");
        int p = Math.max(0, page);
        int s = Math.clamp(size, 1, 50);
        String tabName = tab == null ? null : tab.name();
        String pattern = PageServiceImpl.likePattern(text);
        long total = chats.countSearch(userId, tabName, pattern);
        List<ChatRepository.SearchHit> hits = total == 0 ? List.of()
                : chats.search(userId, tabName, pattern, text.toLowerCase(Locale.ROOT), s, (long) p * s);
        Map<UUID, Chat> byId = chats.findAllById(hits.stream().map(ChatRepository.SearchHit::getChatId).toList())
                .stream().filter(c -> userId.equals(c.getUserId()))
                .collect(Collectors.toMap(Chat::getId, c -> c));
        List<ChatSearchHitDto> items = new ArrayList<>();
        for (ChatRepository.SearchHit h : hits) {
            Chat c = byId.get(h.getChatId());
            if (c == null) continue;
            boolean titleMatch = c.getTitle() != null && indexOfIgnoreCase(c.getTitle(), text) >= 0;
            if (h.getMessageId() == null) {
                items.add(new ChatSearchHitDto(mapper.toDto(c), titleMatch, null, null, null, null));
                continue;
            }
            Snippet sn = snippet(h.getExcerpt() == null ? "" : h.getExcerpt(), text,
                    h.getExcerptFrom() != null && h.getExcerptFrom() > 1,
                    h.getContentLength() != null && h.getExcerptFrom() != null
                            && h.getExcerptFrom() - 1 + codePoints(h.getExcerpt()) < h.getContentLength());
            items.add(new ChatSearchHitDto(mapper.toDto(c), titleMatch, h.getMessageId(), sn.text(), sn.start(),
                    sn.length()));
        }
        int pages = (int) Math.ceil(total / (double) s);
        return new PageResponse<>(items, p, s, total, pages);
    }

    record Snippet(String text, Integer start, Integer length) {}

    /**
     * About {@link #SNIPPET_SIDE} characters on each side of the first hit, whitespace runs shown as one space, "…"
     * where text was cut. Counts characters, never words (Khmer has no spaces between words).
     */
    static Snippet snippet(String excerpt, String q, boolean cutBefore, boolean cutAfter) {
        int at = indexOfIgnoreCase(excerpt, q);
        if (at < 0) {
            String head = flat(excerpt.substring(0, offset(excerpt, 0, 2 * SNIPPET_SIDE)));
            boolean more = cutAfter || head.length() < flat(excerpt).length();
            return new Snippet((cutBefore ? "…" : "") + head.strip() + (more ? "…" : ""), null, null);
        }
        int end = at + q.length();
        int from = offset(excerpt, at, -SNIPPET_SIDE);
        int to = offset(excerpt, end, SNIPPET_SIDE);
        String before = flat(excerpt.substring(from, at)).stripLeading();
        String hit = flat(excerpt.substring(at, end));
        String after = flat(excerpt.substring(end, to)).stripTrailing();
        String lead = cutBefore || from > 0 ? "…" : "";
        String text = lead + before + hit + after + (cutAfter || to < excerpt.length() ? "…" : "");
        return new Snippet(text, lead.length() + before.length(), hit.length());
    }

    /** Case-insensitive like the SQL (simple case folding per character), in UTF-16 units; -1 when absent. */
    static int indexOfIgnoreCase(String s, String q) {
        for (int i = 0; i + q.length() <= s.length(); i++) if (s.regionMatches(true, i, q, 0, q.length())) return i;
        return -1;
    }

    /** Moves {@code n} code points from {@code i} (negative = back), stopping at the ends. */
    private static int offset(String s, int i, int n) {
        int j = i;
        for (int k = 0; k < Math.abs(n); k++) {
            if (n > 0 ? j >= s.length() : j <= 0) break;
            j = n > 0 ? s.offsetByCodePoints(j, 1) : s.offsetByCodePoints(j, -1);
        }
        return j;
    }

    private static String flat(String s) {
        return s.replaceAll("\\s+", " ");
    }

    private static int codePoints(String s) {
        return s == null ? 0 : s.codePointCount(0, s.length());
    }

    @Override
    @Transactional
    public ChatDto create(UUID userId, CreateChatRequest r) {
        Chat c = Chat.builder().userId(userId).tab(r.tab()).updatedAt(Instant.now()).build();
        if (r.documentIds() != null) c.setDocumentIds(readyDocuments(userId, r.documentIds()));
        if (r.title() != null && !r.title().isBlank()) {
            c.setTitle(r.title().trim());
            c.setTitleSource(TitleSource.USER);
        }
        return mapper.toDto(chats.saveAndFlush(c));
    }

    @Override
    @Transactional(readOnly = true)
    public ChatDto get(UUID userId, UUID chatId) {
        return mapper.toDto(owned(userId, chatId));
    }

    @Override
    @Transactional
    public ChatDto update(UUID userId, UUID chatId, UpdateChatRequest r) {
        Chat c = owned(userId, chatId);
        if (r.title() != null) {
            if (r.title().isBlank()) throw ApiException.validation("title", "Title must not be empty.");
            c.setTitle(r.title().trim());
            c.setTitleSource(TitleSource.USER);
            c.setUpdatedAt(Instant.now());
        }
        if (r.documentIds() != null) {
            c.getDocumentIds().clear();
            c.getDocumentIds().addAll(readyDocuments(userId, r.documentIds()));
        }
        if (r.pinned() != null) c.setPinned(r.pinned());
        if (Boolean.TRUE.equals(r.removeFromProject())) {
            c.setProjectId(null);
        } else if (r.projectId() != null) {
            projects.findByIdAndUserId(r.projectId(), userId)
                    .orElseThrow(() -> ApiException.validation("projectId", "Project not found."));
            c.setProjectId(r.projectId());
        }
        if (r.activeLeafId() != null) {
            messages.findByIdAndChatId(r.activeLeafId(), chatId)
                    .orElseThrow(() -> ApiException.validation("activeLeafId", "Message is not part of this chat."));
            c.setActiveLeafId(r.activeLeafId());
        }
        return mapper.toDto(chats.saveAndFlush(c));
    }

    /** API_CONTRACT §6.3: `documentIds` must be READY documents of the user. */
    private java.util.Set<UUID> readyDocuments(UUID userId, java.util.List<UUID> ids) {
        var wanted = new java.util.LinkedHashSet<>(ids);
        if (wanted.size() > 50) throw ApiException.validation("documentIds", "At most 50 documents per chat.");
        var found = documents.findByUserIdAndIdIn(userId, wanted);
        boolean ok = found.size() == wanted.size()
                && found.stream().allMatch(d -> d.getStatus() == com.learnai.entity.enums.DocumentStatus.READY);
        if (!ok) throw ApiException.validation("documentIds", "documentIds must be your READY documents.");
        return wanted;
    }

    @Override
    @Transactional
    public void delete(UUID userId, UUID chatId) {
        chats.delete(owned(userId, chatId));
    }

    @Override
    @Transactional(readOnly = true)
    public ChatMessagesResponse messages(UUID userId, UUID chatId) {
        Chat c = owned(userId, chatId);
        var list = messages.findByChatIdOrderByCreatedAtAsc(chatId, Limit.of(MAX_MESSAGES + 1));
        if (list.size() > MAX_MESSAGES) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This chat is too long to load.");
        }
        Map<UUID, Feedback> rated = feedback.findByChatId(chatId).stream()
                .collect(Collectors.toMap(Feedback::getMessageId, f -> f));
        return new ChatMessagesResponse(chatId, c.getActiveLeafId(),
                list.stream().map(m -> mapper.toDto(m, rated.get(m.getId()))).toList());
    }

    private Chat owned(UUID userId, UUID chatId) {
        return chats.findByIdAndUserId(chatId, userId).orElseThrow(() -> ApiException.notFound("chat"));
    }
}
