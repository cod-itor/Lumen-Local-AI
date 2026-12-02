package com.learnai.entity;

import com.learnai.entity.enums.PageVersionReason;
import jakarta.persistence.Column;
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

import java.time.Instant;
import java.util.UUID;

/** An earlier state of a page (API_CONTRACT §4.13), table {@code page_versions}. */
@Entity
@Table(name = "page_versions")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class PageVersion {

    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "page_id", nullable = false)
    private UUID pageId;

    @Column(name = "user_id", nullable = false)
    private UUID userId;

    @Column(nullable = false)
    private long revision;

    @Column(nullable = false, length = 200)
    private String title;

    @Column(nullable = false, columnDefinition = "text")
    private String content;

    @Column(name = "content_bytes", nullable = false)
    private int contentBytes;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private PageVersionReason reason;

    @Column(length = 80)
    private String label;

    /** BEFORE_AI only: the proposal group it was saved for (one per page and group). */
    @Column(name = "group_id")
    private UUID groupId;

    /** Set by the service, so versions written in one request keep their order. */
    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;
}
