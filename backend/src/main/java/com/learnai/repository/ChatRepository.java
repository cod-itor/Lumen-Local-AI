package com.learnai.repository;

import com.learnai.entity.Chat;
import com.learnai.entity.enums.Tab;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import jakarta.persistence.LockModeType;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface ChatRepository extends JpaRepository<Chat, UUID> {

    Page<Chat> findByUserIdAndTabOrderByUpdatedAtDesc(UUID userId, Tab tab, Pageable pageable);

    Page<Chat> findByUserIdAndTabAndTitleContainingIgnoreCaseOrderByUpdatedAtDesc(UUID userId, Tab tab, String q,
                                                                                  Pageable pageable);

    Optional<Chat> findByIdAndUserId(UUID id, UUID userId);

    Page<Chat> findByUserIdAndTabAndProjectIdOrderByUpdatedAtDesc(UUID userId, Tab tab, UUID projectId,
                                                                   Pageable pageable);

    long countByUserIdAndProjectId(UUID userId, UUID projectId);

    /** Chat search: a chat whose title or any message contains the text; its newest matching message, cut around the hit. */
    interface SearchHit {
        UUID getChatId();

        UUID getMessageId();

        String getExcerpt();

        Integer getExcerptFrom();

        Integer getContentLength();
    }

    String SEARCH_FROM = """
             FROM chats c
             LEFT JOIN LATERAL (SELECT m.id, m.content FROM messages m
                                 WHERE m.chat_id = c.id AND lower(m.content) LIKE :q ESCAPE '!'
                                 ORDER BY m.created_at DESC LIMIT 1) h ON true
            WHERE c.user_id = :userId AND (CAST(:tab AS varchar) IS NULL OR c.tab = CAST(:tab AS varchar))
              AND (h.id IS NOT NULL OR lower(c.title) LIKE :q ESCAPE '!')""";

    /** {@code q}: a LIKE pattern on lower-case text; {@code needle}: the lower-case text itself, to cut the excerpt. */
    @Query(value = """
            SELECT c.id AS chatId, h.id AS messageId,
                   substr(h.content, greatest(strpos(lower(h.content), :needle) - 200, 1),
                          400 + char_length(:needle)) AS excerpt,
                   greatest(strpos(lower(h.content), :needle) - 200, 1) AS excerptFrom,
                   char_length(h.content) AS contentLength""" + SEARCH_FROM + """
             ORDER BY c.updated_at DESC, c.id LIMIT :limit OFFSET :offset""", nativeQuery = true)
    List<SearchHit> search(UUID userId, String tab, String q, String needle, int limit, long offset);

    @Query(value = "SELECT count(*)" + SEARCH_FROM, nativeQuery = true)
    long countSearch(UUID userId, String tab, String q);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select c from Chat c where c.id = :id")
    Optional<Chat> findForUpdate(UUID id);
}
