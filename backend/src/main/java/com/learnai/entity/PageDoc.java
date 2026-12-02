package com.learnai.entity;

import com.learnai.entity.enums.PageOrigin;
import com.learnai.entity.enums.PageTitleSource;
import jakarta.persistence.Column;
import jakarta.persistence.Convert;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;
import org.hibernate.annotations.CreationTimestamp;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.JsonNodeFactory;

import java.time.Instant;
import java.util.UUID;

/**
 * A page (API_CONTRACT §4.13), table {@code pages}. Named PageDoc so it does not clash with Spring Data's Page.
 * Only the person's save and restore change {@code title}, {@code content} and {@code revision} (R1).
 */
@Entity
@Table(name = "pages")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class PageDoc {

    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "user_id", nullable = false)
    private UUID userId;

    @Column(nullable = false, length = 200)
    private String title;

    @Enumerated(EnumType.STRING)
    @Column(name = "title_source", nullable = false, length = 8)
    @Builder.Default
    private PageTitleSource titleSource = PageTitleSource.DEFAULT;

    @Column(nullable = false, columnDefinition = "text")
    @Builder.Default
    private String content = "";

    /** UTF-8 size of {@code content}. */
    @Column(name = "content_bytes", nullable = false)
    private int contentBytes;

    @Column(name = "word_count", nullable = false)
    private int wordCount;

    @Column(nullable = false)
    private long revision;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 12)
    private PageOrigin origin;

    @Column(name = "chat_id")
    private UUID chatId;

    @Column(name = "source_document_id")
    private UUID sourceDocumentId;

    @Column(name = "source_message_id")
    private UUID sourceMessageId;

    @Column(name = "source_filename", length = 255)
    private String sourceFilename;

    /** The Document this page was last copied into ("Use as a source"); null after that document is deleted. */
    @Column(name = "source_copy_document_id")
    private UUID sourceCopyDocumentId;

    /** The page revision that copy holds. */
    @Column(name = "source_copy_revision")
    private Long sourceCopyRevision;

    /** PageSource[] (at most 50). */
    @Convert(converter = JsonNodeConverter.class)
    @Column(nullable = false, columnDefinition = "jsonb")
    @Builder.Default
    private JsonNode sources = JsonNodeFactory.instance.arrayNode();

    /** PageWriting or null; written by the page turns (stage 2). */
    @Convert(converter = JsonNodeConverter.class)
    @Column(columnDefinition = "jsonb")
    private JsonNode writing;

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    /** Set explicitly: a page moves up the list only when it is edited. */
    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;
}
