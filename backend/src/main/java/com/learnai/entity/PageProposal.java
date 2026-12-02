package com.learnai.entity;

import com.learnai.entity.enums.ProposalJoin;
import com.learnai.entity.enums.ProposalKind;
import com.learnai.entity.enums.ProposalStatus;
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
 * An AI result waiting for the person's yes or no (API_CONTRACT §4.13), table {@code page_proposals}. The browser
 * inserts an accepted proposal and saves the page; the server never writes it into a page.
 */
@Entity
@Table(name = "page_proposals")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class PageProposal {

    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "page_id", nullable = false)
    private UUID pageId;

    @Column(name = "user_id", nullable = false)
    private UUID userId;

    @Column(name = "turn_id")
    private UUID turnId;

    @Column(name = "group_id", nullable = false)
    private UUID groupId;

    @Column(name = "message_id")
    private UUID messageId;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 12)
    private ProposalKind kind;

    @Column(length = 12)
    private String op;

    @Column(length = 12)
    private String tone;

    @Column(length = 500)
    private String instruction;

    /** PageAnchor. */
    @Convert(converter = JsonNodeConverter.class)
    @Column(nullable = false, columnDefinition = "jsonb")
    private JsonNode anchor;

    @Column(name = "part_index")
    private Short partIndex;

    @Column(name = "part_total")
    private Short partTotal;

    @Column(name = "section_id", length = 8)
    private String sectionId;

    @Column(nullable = false, columnDefinition = "text")
    private String text;

    @Column(length = 200)
    private String title;

    @Enumerated(EnumType.STRING)
    @Column(name = "join_mode", nullable = false, length = 6)
    @Builder.Default
    private ProposalJoin joinMode = ProposalJoin.BLOCK;

    @Column(name = "auto_accept", nullable = false)
    private boolean autoAccept;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 8)
    @Builder.Default
    private ProposalStatus status = ProposalStatus.PENDING;

    /** PageWarning[]. */
    @Convert(converter = JsonNodeConverter.class)
    @Column(nullable = false, columnDefinition = "jsonb")
    @Builder.Default
    private JsonNode warnings = JsonNodeFactory.instance.arrayNode();

    @Column(length = 100)
    private String model;

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "resolved_at")
    private Instant resolvedAt;
}
