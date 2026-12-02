package com.learnai.service.impl;

import com.learnai.config.PagesProperties;
import com.learnai.dto.request.PageRequests;
import com.learnai.dto.response.PageDtos.PageSaveResult;
import com.learnai.dto.response.PageDtos.VersionResult;
import com.learnai.entity.Chat;
import com.learnai.entity.Document;
import com.learnai.entity.PageDoc;
import com.learnai.entity.PageProposal;
import com.learnai.entity.PageVersion;
import com.learnai.entity.enums.PageOrigin;
import com.learnai.entity.enums.PageTitleSource;
import com.learnai.entity.enums.PageVersionReason;
import com.learnai.entity.enums.ProposalKind;
import com.learnai.entity.enums.ProposalStatus;
import com.learnai.exception.ApiException;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.DocumentRepository;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.repository.MessageRepository;
import com.learnai.repository.PageDocRepository;
import com.learnai.repository.PageProposalRepository;
import com.learnai.repository.PageVersionRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.node.JsonNodeFactory;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** API_CONTRACT §6.13 save rules 1-8, versions, restore, delete and create, with an in-memory version table. */
class PageServiceTest {

    private static final UUID USER = UUID.randomUUID();
    /** Small limits so sizes are easy to reach: 100 bytes per page, 3 pages, 4 versions, 1 MB storage. */
    private static final PagesProperties LIMITS = new PagesProperties(1, 3, 4, 1, 10, 12);

    private final PageDocRepository pages = mock(PageDocRepository.class);
    private final PageVersionRepository versions = mock(PageVersionRepository.class);
    private final PageProposalRepository proposals = mock(PageProposalRepository.class);
    private final ChatRepository chats = mock(ChatRepository.class);
    private final DocumentRepository documents = mock(DocumentRepository.class);
    private final MessageRepository messages = mock(MessageRepository.class);
    private final HarnessTurnRepository turns = mock(HarnessTurnRepository.class);
    private final List<PageVersion> rows = new ArrayList<>();
    private final List<PageProposal> props = new ArrayList<>();
    private PageServiceImpl service;
    private PageDoc page;
    private long otherStorage;

    @BeforeEach
    void setUp() {
        service = new PageServiceImpl(pages, versions, proposals, chats, documents, messages, turns, LIMITS);
        page = PageDoc.builder().id(UUID.randomUUID()).userId(USER).title("Notes").content("old text")
                .contentBytes(8).revision(5).origin(PageOrigin.BLANK)
                .createdAt(Instant.now().minus(1, ChronoUnit.HOURS))
                .updatedAt(Instant.now().minus(1, ChronoUnit.HOURS)).build();
        when(pages.findForUpdate(page.getId())).thenReturn(Optional.of(page));
        when(pages.findByIdAndUserId(page.getId(), USER)).thenReturn(Optional.of(page));
        when(pages.saveAndFlush(any())).thenAnswer(i -> i.getArgument(0));
        when(pages.sumContentBytes(USER)).thenAnswer(i -> (long) page.getContentBytes() + otherStorage);
        when(turns.findOpenByLockKey(anyString())).thenReturn(List.of());
        wireVersions();
        when(proposals.findByPageIdAndIdIn(eq(page.getId()), anyCollection())).thenAnswer(i -> {
            Collection<?> ids = i.getArgument(1);
            return props.stream().filter(p -> ids.contains(p.getId())).toList();
        });
        when(proposals.findByPageIdAndStatusInOrderByCreatedAtAsc(any(), anyCollection())).thenReturn(List.of());
    }

    /** page_versions as a list: insert, newest, oldest first, delete, exists, sum. */
    private void wireVersions() {
        when(versions.saveAndFlush(any())).thenAnswer(i -> {
            PageVersion v = i.getArgument(0);
            if (v.getId() == null) v.setId(UUID.randomUUID());
            rows.add(v);
            return v;
        });
        when(versions.findFirstByPageIdOrderByCreatedAtDescRevisionDesc(any())).thenAnswer(i -> rows.stream()
                .max(order()).map(PageServiceTest::summaryOf));
        when(versions.findByPageIdOrderByCreatedAtAscRevisionAsc(any())).thenAnswer(i -> rows.stream()
                .sorted(order()).map(PageServiceTest::summaryOf).toList());
        when(versions.findById(any())).thenAnswer(i -> rows.stream()
                .filter(v -> v.getId().equals(i.getArgument(0))).findFirst());
        when(versions.findByIdAndPageId(any(), any())).thenAnswer(i -> rows.stream()
                .filter(v -> v.getId().equals(i.getArgument(0))).findFirst());
        org.mockito.Mockito.doAnswer(i -> rows.removeIf(v -> v.getId().equals(i.getArgument(0))))
                .when(versions).deleteById(any());
        when(versions.existsByPageIdAndGroupIdAndReason(any(), any(), any())).thenAnswer(i -> rows.stream()
                .anyMatch(v -> i.getArgument(1).equals(v.getGroupId()) && v.getReason() == i.getArgument(2)));
        when(versions.sumContentBytes(USER)).thenAnswer(i ->
                rows.stream().mapToLong(PageVersion::getContentBytes).sum());
    }

    private static Comparator<PageVersion> order() {
        return Comparator.comparing(PageVersion::getCreatedAt).thenComparingLong(PageVersion::getRevision);
    }

    private static PageVersionRepository.Summary summaryOf(PageVersion v) {
        return new PageVersionRepository.Summary() {
            public UUID getId() { return v.getId(); }
            public UUID getPageId() { return v.getPageId(); }
            public long getRevision() { return v.getRevision(); }
            public String getTitle() { return v.getTitle(); }
            public int getContentBytes() { return v.getContentBytes(); }
            public PageVersionReason getReason() { return v.getReason(); }
            public String getLabel() { return v.getLabel(); }
            public Instant getCreatedAt() { return v.getCreatedAt(); }
        };
    }

    private PageVersion version(PageVersionReason reason, long revision, int bytes, Instant at) {
        PageVersion v = PageVersion.builder().id(UUID.randomUUID()).pageId(page.getId()).userId(USER)
                .revision(revision).title("Notes").content("x".repeat(bytes)).contentBytes(bytes).reason(reason)
                .createdAt(at).build();
        rows.add(v);
        return v;
    }

    private PageProposal proposal(ProposalStatus status, UUID group, boolean autoAccept) {
        PageProposal p = PageProposal.builder().id(UUID.randomUUID()).pageId(page.getId()).userId(USER)
                .groupId(group).kind(ProposalKind.EDIT).anchor(JSON.createObjectNode().put("kind", "END"))
                .text("new").status(status).autoAccept(autoAccept).build();
        props.add(p);
        return p;
    }

    private static PageRequests.SavePage save(Long expected, String title, String content) {
        return new PageRequests.SavePage(expected, title, null, content, null, null, null, null);
    }

    private static PageRequests.SavePage resolve(Long expected, String content, PageRequests.Resolve... r) {
        return new PageRequests.SavePage(expected, null, null, content, null, null, null, List.of(r));
    }

    private static Map<String, Object> details(Throwable t) {
        return ((ApiException) t).getDetails();
    }

    private static void assertCode(Throwable t, int status, String code) {
        assertThat(t).isInstanceOf(ApiException.class);
        assertThat(((ApiException) t).getStatus().value()).isEqualTo(status);
        assertThat(((ApiException) t).getCode()).isEqualTo(code);
    }

    // ------------------------------------------------------------------ rule 1 and 2

    @Test
    void aChangeNeedsTheExpectedRevision() {
        Throwable t = org.assertj.core.api.Assertions.catchThrowable(() ->
                service.save(USER, page.getId(), save(null, null, "new")));
        assertCode(t, 400, "VALIDATION_ERROR");
        assertThat(page.getContent()).isEqualTo("old text");
    }

    @Test
    void aStaleSaveIsRefusedWithTheCurrentRevision() {
        Throwable t = org.assertj.core.api.Assertions.catchThrowable(() ->
                service.save(USER, page.getId(), save(4L, null, "new")));
        assertCode(t, 409, "CONFLICT");
        assertThat(details(t)).containsEntry("currentState", "STALE").containsEntry("currentRevision", 5L)
                .containsKey("updatedAt");
        assertThat(page.getContent()).isEqualTo("old text");
        assertThat(rows).isEmpty();
    }

    @Test
    void aForcedSaveKeepsTheOtherTextAsAConflictVersionFirst() {
        PageSaveResult r = service.save(USER, page.getId(), new PageRequests.SavePage(2L, null, null, "mine", null,
                null, true, null));
        assertThat(rows).singleElement().satisfies(v -> {
            assertThat(v.getReason()).isEqualTo(PageVersionReason.CONFLICT);
            assertThat(v.getContent()).isEqualTo("old text");
            assertThat(v.getRevision()).isEqualTo(5);
        });
        assertThat(page.getContent()).isEqualTo("mine");
        assertThat(r.revision()).isEqualTo(6);
        assertThat(r.versionCreated()).isTrue();
    }

    @Test
    void anotherPersonsPageIsNotFound() {
        Throwable t = org.assertj.core.api.Assertions.catchThrowable(() ->
                service.save(UUID.randomUUID(), page.getId(), save(5L, null, "new")));
        assertCode(t, 404, "NOT_FOUND");
        Throwable g = org.assertj.core.api.Assertions.catchThrowable(() ->
                service.get(UUID.randomUUID(), page.getId()));
        assertCode(g, 404, "NOT_FOUND");
    }

    // ------------------------------------------------------------------ rule 3

    @Test
    void acceptingTwoPartsOfOneGroupWritesOneBeforeAiVersion() {
        UUID group = UUID.randomUUID();
        PageProposal a = proposal(ProposalStatus.PENDING, group, false);
        PageProposal b = proposal(ProposalStatus.PENDING, group, false);
        service.save(USER, page.getId(), resolve(5L, "old text with a and b",
                new PageRequests.Resolve(a.getId(), ProposalStatus.ACCEPTED),
                new PageRequests.Resolve(b.getId(), ProposalStatus.ACCEPTED)));
        assertThat(rows).singleElement().satisfies(v -> {
            assertThat(v.getReason()).isEqualTo(PageVersionReason.BEFORE_AI);
            assertThat(v.getGroupId()).isEqualTo(group);
            assertThat(v.getContent()).isEqualTo("old text");
        });
        assertThat(a.getStatus()).isEqualTo(ProposalStatus.ACCEPTED);
        assertThat(a.getResolvedAt()).isNotNull();
        assertThat(page.getRevision()).isEqualTo(6);

        // A later part of the same group, in another request: no second BEFORE_AI version.
        PageProposal c = proposal(ProposalStatus.PENDING, group, false);
        service.save(USER, page.getId(), resolve(6L, "old text with a, b and c",
                new PageRequests.Resolve(c.getId(), ProposalStatus.ACCEPTED)));
        assertThat(rows).hasSize(1);
    }

    @Test
    void anAutoAcceptedProposalWritesNoBeforeAiVersion() {
        page.setCreatedAt(Instant.now()); // no AUTO version is due either
        PageProposal a = proposal(ProposalStatus.PENDING, UUID.randomUUID(), true);
        service.save(USER, page.getId(), resolve(5L, "old text plus",
                new PageRequests.Resolve(a.getId(), ProposalStatus.ACCEPTED)));
        assertThat(rows).isEmpty();
    }

    @Test
    void acceptingNeedsTheContent() {
        PageProposal a = proposal(ProposalStatus.PENDING, UUID.randomUUID(), false);
        Throwable t = org.assertj.core.api.Assertions.catchThrowable(() -> service.save(USER, page.getId(),
                resolve(null, null, new PageRequests.Resolve(a.getId(), ProposalStatus.ACCEPTED))));
        assertCode(t, 400, "VALIDATION_ERROR");
        assertThat(details(t).get("fields")).isEqualTo(Map.of("content", "Accepting a proposal needs the new content."));
    }

    @Test
    void aResolveOnlyRequestNeedsNoRevisionAndChangesNothingElse() {
        PageProposal a = proposal(ProposalStatus.PENDING, UUID.randomUUID(), false);
        PageSaveResult r = service.save(USER, page.getId(),
                resolve(null, null, new PageRequests.Resolve(a.getId(), ProposalStatus.REJECTED)));
        assertThat(a.getStatus()).isEqualTo(ProposalStatus.REJECTED);
        assertThat(r.revision()).isEqualTo(5);
        assertThat(rows).isEmpty();
    }

    @Test
    void aStaleProposalMayOnlyBeRejectedAndADecidedOneIsResolved() {
        PageProposal stale = proposal(ProposalStatus.STALE, UUID.randomUUID(), false);
        Throwable t = org.assertj.core.api.Assertions.catchThrowable(() -> service.save(USER, page.getId(),
                resolve(5L, "x", new PageRequests.Resolve(stale.getId(), ProposalStatus.ACCEPTED))));
        assertCode(t, 409, "CONFLICT");
        assertThat(details(t)).containsEntry("currentState", "RESOLVED");

        service.save(USER, page.getId(), resolve(null, null,
                new PageRequests.Resolve(stale.getId(), ProposalStatus.REJECTED)));
        assertThat(stale.getStatus()).isEqualTo(ProposalStatus.REJECTED);

        // Already in that outcome: ignored. Rejected to accepted: RESOLVED.
        service.save(USER, page.getId(), resolve(null, null,
                new PageRequests.Resolve(stale.getId(), ProposalStatus.REJECTED)));
        Throwable u = org.assertj.core.api.Assertions.catchThrowable(() -> service.save(USER, page.getId(),
                resolve(5L, "x", new PageRequests.Resolve(stale.getId(), ProposalStatus.ACCEPTED))));
        assertThat(details(u)).containsEntry("currentState", "RESOLVED");
    }

    @Test
    void aProposalOfAnotherPageIsNotFound() {
        Throwable t = org.assertj.core.api.Assertions.catchThrowable(() -> service.save(USER, page.getId(),
                resolve(null, null, new PageRequests.Resolve(UUID.randomUUID(), ProposalStatus.REJECTED))));
        assertCode(t, 404, "NOT_FOUND");
    }

    @Test
    void moveRules() {
        assertThat(PageServiceImpl.canMove(ProposalStatus.PENDING, ProposalStatus.STALE)).isTrue();
        assertThat(PageServiceImpl.canMove(ProposalStatus.STALE, ProposalStatus.REJECTED)).isTrue();
        assertThat(PageServiceImpl.canMove(ProposalStatus.STALE, ProposalStatus.ACCEPTED)).isFalse();
        assertThat(PageServiceImpl.canMove(ProposalStatus.ACCEPTED, ProposalStatus.REJECTED)).isFalse();
    }

    // ------------------------------------------------------------------ rule 4 and 5

    @Test
    void titlesAreTrimmedAndCheckedAndSavedAsTheUsers() {
        service.save(USER, page.getId(), save(5L, "  Plan  ", null));
        assertThat(page.getTitle()).isEqualTo("Plan");
        assertThat(page.getTitleSource()).isEqualTo(PageTitleSource.USER);
        assertCode(org.assertj.core.api.Assertions.catchThrowable(() ->
                service.save(USER, page.getId(), save(6L, "   ", null))), 400, "VALIDATION_ERROR");
        assertCode(org.assertj.core.api.Assertions.catchThrowable(() ->
                service.save(USER, page.getId(), save(6L, "ក".repeat(201), null))), 400, "VALIDATION_ERROR");
        service.save(USER, page.getId(), new PageRequests.SavePage(6L, "ក".repeat(200), PageTitleSource.AI, null,
                null, null, null, null));
        assertThat(page.getTitleSource()).isEqualTo(PageTitleSource.AI);
    }

    @Test
    void contentWithNulIsRefusedAndTooLongContentGivesTheLimitAndSize() {
        assertCode(org.assertj.core.api.Assertions.catchThrowable(() ->
                service.save(USER, page.getId(), save(5L, null, "a\0b"))), 400, "VALIDATION_ERROR");
        String khmer = "ក".repeat(342); // 3 bytes each: 1026 bytes > 1024
        Throwable t = org.assertj.core.api.Assertions.catchThrowable(() ->
                service.save(USER, page.getId(), save(5L, null, khmer)));
        assertCode(t, 413, "PAYLOAD_TOO_LARGE");
        assertThat(details(t)).containsEntry("maxBytes", 1024).containsEntry("bytes", 1026);
        service.save(USER, page.getId(), save(5L, null, "ក".repeat(341)));
        assertThat(page.getContentBytes()).isEqualTo(1023);
    }

    @Test
    void overQuotaTheOldestAutoVersionsGoFirstThenTheSaveIsRefused() {
        Instant old = Instant.now().minus(1, ChronoUnit.DAYS);
        PageVersion auto1 = version(PageVersionReason.AUTO, 1, 500, old);
        version(PageVersionReason.MANUAL, 2, 500, old.plusSeconds(1));
        PageVersion auto2 = version(PageVersionReason.AUTO, 3, 500, old.plusSeconds(2));
        version(PageVersionReason.MANUAL, 4, 10, Instant.now()); // newest: no AUTO version is due
        otherStorage = 1024L * 1024 - 1510 - 8 - 500; // 500 bytes left before the save
        service.save(USER, page.getId(), save(5L, null, "y".repeat(1000)));
        assertThat(rows).doesNotContain(auto1).contains(auto2);
        assertThat(page.getContentBytes()).isEqualTo(1000);

        otherStorage += 5000;
        Throwable t = org.assertj.core.api.Assertions.catchThrowable(() ->
                service.save(USER, page.getId(), save(6L, null, "z".repeat(1020))));
        assertCode(t, 429, "QUOTA_EXCEEDED");
        assertThat(details(t)).containsEntry("quota", "pageStorage").containsEntry("limit", 1024L * 1024);
    }

    @Test
    void aSmallerSaveIsNeverRefusedForQuota() {
        otherStorage = 2L * 1024 * 1024;
        service.save(USER, page.getId(), save(5L, null, "new"));
        assertThat(page.getContent()).isEqualTo("new");
    }

    // ------------------------------------------------------------------ rule 6, 7 and 8

    @Test
    void anAutoVersionIsKeptWhenTheLastOneIsTenMinutesOld() {
        version(PageVersionReason.MANUAL, 3, 4, Instant.now().minus(11, ChronoUnit.MINUTES));
        PageSaveResult r = service.save(USER, page.getId(), save(5L, null, "new text"));
        assertThat(rows).hasSize(2).last().satisfies(v -> {
            assertThat(v.getReason()).isEqualTo(PageVersionReason.AUTO);
            assertThat(v.getContent()).isEqualTo("old text");
            assertThat(v.getRevision()).isEqualTo(5);
        });
        assertThat(r.versionCreated()).isTrue();
        assertThat(r.historyFull()).isFalse();
    }

    @Test
    void noAutoVersionWithinTenMinutes() {
        version(PageVersionReason.MANUAL, 3, 4, Instant.now().minus(9, ChronoUnit.MINUTES));
        PageSaveResult r = service.save(USER, page.getId(), save(5L, null, "new text"));
        assertThat(rows).hasSize(1);
        assertThat(r.versionCreated()).isFalse();
    }

    @Test
    void theFirstAutoVersionCountsFromThePageCreation() {
        page.setCreatedAt(Instant.now().minus(5, ChronoUnit.MINUTES));
        service.save(USER, page.getId(), save(5L, null, "new text"));
        assertThat(rows).isEmpty();
        page.setCreatedAt(Instant.now().minus(15, ChronoUnit.MINUTES));
        service.save(USER, page.getId(), save(6L, null, "newer text"));
        assertThat(rows).singleElement().extracting(PageVersion::getReason).isEqualTo(PageVersionReason.AUTO);
    }

    @Test
    void anAutoVersionThatDoesNotFitIsSkippedAndTheSaveStillWorks() {
        otherStorage = 1024L * 1024 - 8 - 5; // the page grows by 2 bytes, the 8-byte copy does not fit
        PageSaveResult r = service.save(USER, page.getId(), save(5L, null, "old text!!"));
        assertThat(rows).isEmpty();
        assertThat(r.historyFull()).isTrue();
        assertThat(r.versionCreated()).isFalse();
        assertThat(page.getContent()).isEqualTo("old text!!");
    }

    @Test
    void anIdenticalSaveKeepsTheRevision() {
        PageSaveResult r = service.save(USER, page.getId(), save(5L, "Notes", "old text"));
        assertThat(r.revision()).isEqualTo(5);
        assertThat(rows).isEmpty();
        r = service.save(USER, page.getId(), save(5L, "Other", null));
        assertThat(r.revision()).isEqualTo(6);
    }

    @Test
    void noVersionWhenTheNewestHoldsTheCurrentRevision() {
        PageVersion same = version(PageVersionReason.MANUAL, 5, 8, Instant.now().minus(1, ChronoUnit.HOURS));
        same.setContent("old text");
        service.save(USER, page.getId(), save(5L, null, "new text"));
        assertThat(rows).containsExactly(same);
    }

    @Test
    void pruningTakesTheOldestAutoThenTheOldestNotManualThenTheOldest() {
        Instant t = Instant.now().minus(1, ChronoUnit.DAYS);
        PageVersion m1 = version(PageVersionReason.MANUAL, 1, 1, t);
        PageVersion c1 = version(PageVersionReason.CONFLICT, 2, 1, t.plusSeconds(1));
        PageVersion a1 = version(PageVersionReason.AUTO, 3, 1, t.plusSeconds(2));
        PageVersion m2 = version(PageVersionReason.MANUAL, 4, 1, t.plusSeconds(3));
        PageVersion a2 = version(PageVersionReason.AUTO, 5, 1, t.plusSeconds(4));
        PageVersion m3 = version(PageVersionReason.MANUAL, 6, 1, t.plusSeconds(5));
        List<PageVersionRepository.Summary> all = rows.stream().map(PageServiceTest::summaryOf).toList();
        assertThat(PageServiceImpl.toPrune(all, 4)).containsExactly(a1.getId(), a2.getId());
        assertThat(PageServiceImpl.toPrune(all, 3)).containsExactly(a1.getId(), a2.getId(), c1.getId());
        assertThat(PageServiceImpl.toPrune(all, 1)).containsExactly(a1.getId(), a2.getId(), c1.getId(),
                m1.getId(), m2.getId());
        assertThat(PageServiceImpl.toPrune(all, 6)).isEmpty();
        assertThat(m3).isNotNull();
    }

    @Test
    void writingAVersionPrunesToTheLimit() {
        Instant t = Instant.now().minus(1, ChronoUnit.DAYS);
        for (int i = 0; i < 4; i++) version(PageVersionReason.MANUAL, i, 1, t.plusSeconds(i));
        PageVersion oldest = rows.getFirst();
        VersionResult r = service.createVersion(USER, page.getId(), new PageRequests.CreateVersion(null, "v1", null,
                null));
        assertThat(r.created()).isTrue();
        assertThat(rows).hasSize(4).doesNotContain(oldest);
        assertThat(r.version().label()).isEqualTo("v1");
    }

    // ------------------------------------------------------------------ versions and restore

    @Test
    void savingAVersionOfAStoredRevisionAnswersTheStoredRow() {
        PageVersion auto = version(PageVersionReason.AUTO, 5, 8, Instant.now().minus(1, ChronoUnit.HOURS));
        auto.setContent("old text");
        VersionResult r = service.createVersion(USER, page.getId(),
                new PageRequests.CreateVersion(PageVersionReason.MANUAL, "keep", null, null));
        assertThat(r.created()).isFalse();
        assertThat(r.version().id()).isEqualTo(auto.getId());
        assertThat(auto.getReason()).isEqualTo(PageVersionReason.MANUAL); // kept from pruning now
        assertThat(rows).hasSize(1);
    }

    @Test
    void aCallersCopyIsAConflictVersionAndThePageStays() {
        VersionResult r = service.createVersion(USER, page.getId(),
                new PageRequests.CreateVersion(null, null, "Mine", "my lost text"));
        assertThat(r.created()).isTrue();
        assertThat(r.version().reason()).isEqualTo(PageVersionReason.CONFLICT);
        assertThat(rows.getFirst().getContent()).isEqualTo("my lost text");
        assertThat(page.getContent()).isEqualTo("old text");
        assertThat(page.getRevision()).isEqualTo(5);
        assertCode(org.assertj.core.api.Assertions.catchThrowable(() -> service.createVersion(USER, page.getId(),
                new PageRequests.CreateVersion(PageVersionReason.AUTO, null, null, null))), 400, "VALIDATION_ERROR");
    }

    @Test
    void restoreKeepsTheCurrentTextAndMarksPendingProposalsStale() {
        PageVersion v = version(PageVersionReason.MANUAL, 2, 9, Instant.now().minus(1, ChronoUnit.HOURS));
        v.setTitle("Draft");
        v.setContent("draft one");
        service.restore(USER, page.getId(), v.getId(), new PageRequests.Restore(5L));
        assertThat(rows).hasSize(2).last().satisfies(b -> {
            assertThat(b.getReason()).isEqualTo(PageVersionReason.BEFORE_RESTORE);
            assertThat(b.getContent()).isEqualTo("old text");
        });
        assertThat(page.getTitle()).isEqualTo("Draft");
        assertThat(page.getContent()).isEqualTo("draft one");
        assertThat(page.getRevision()).isEqualTo(6);
        verify(proposals).markPendingStale(page.getId());
    }

    @Test
    void restoreIsRefusedWhenStaleOrWhileTheAiWrites() {
        PageVersion v = version(PageVersionReason.MANUAL, 2, 9, Instant.now());
        Throwable s = org.assertj.core.api.Assertions.catchThrowable(() ->
                service.restore(USER, page.getId(), v.getId(), new PageRequests.Restore(4L)));
        assertThat(details(s)).containsEntry("currentState", "STALE");
        when(turns.findOpenByLockKey("page:" + page.getId())).thenReturn(List.of(UUID.randomUUID()));
        Throwable b = org.assertj.core.api.Assertions.catchThrowable(() ->
                service.restore(USER, page.getId(), v.getId(), new PageRequests.Restore(5L)));
        assertCode(b, 409, "CONFLICT");
        assertThat(details(b)).containsEntry("currentState", "AI_BUSY");
        verify(proposals, never()).markPendingStale(any());
        assertThat(page.getRevision()).isEqualTo(5);
    }

    // ------------------------------------------------------------------ delete and create

    @Test
    void deleteChecksTheRevisionWhenGiven() {
        Throwable t = org.assertj.core.api.Assertions.catchThrowable(() -> service.delete(USER, page.getId(), 4L));
        assertThat(details(t)).containsEntry("currentState", "STALE");
        verify(pages, never()).delete(any());
        service.delete(USER, page.getId(), null);
        verify(pages).delete(page);
    }

    @Test
    void createRefusesTheFourthPageWithTheCount() {
        when(pages.countByUserId(USER)).thenReturn(3L);
        Throwable t = org.assertj.core.api.Assertions.catchThrowable(() -> service.create(USER, create(null)));
        assertCode(t, 429, "QUOTA_EXCEEDED");
        assertThat(details(t)).containsEntry("quota", "pages").containsEntry("limit", 3L);
        assertThat(service.canCreate(USER)).isFalse();
        when(pages.countByUserId(USER)).thenReturn(2L);
        assertThat(service.canCreate(USER)).isTrue();
    }

    @Test
    void aBlankPageGetsTheDefaultTitle() {
        var dto = service.create(USER, create(null));
        assertThat(dto.title()).isEqualTo("Untitled");
        assertThat(dto.titleSource()).isEqualTo(PageTitleSource.DEFAULT);
        assertThat(dto.origin()).isEqualTo(PageOrigin.BLANK);
        verify(pages).lockUser(USER);
    }

    @Test
    void aCopyTakesTheContentAndACutTitleAndNoHistory() {
        page.setTitle("T".repeat(200));
        page.setTitleSource(PageTitleSource.AI);
        var dto = service.create(USER, new PageRequests.CreatePage(null, null, null, null, null, null, null,
                page.getId(), null));
        assertThat(dto.origin()).isEqualTo(PageOrigin.COPY);
        assertThat(dto.content()).isEqualTo("old text");
        assertThat(dto.title()).hasSize(200).startsWith("TTT");
        assertThat(dto.titleSource()).isEqualTo(PageTitleSource.AI);
        assertThat(rows).isEmpty();
        page.setTitle("Notes");
        assertThat(service.create(USER, new PageRequests.CreatePage(null, null, null, null, null, null, null,
                page.getId(), null)).title()).isEqualTo("Notes (copy)");
    }

    @Test
    void anImportKeepsTheFileNameAndAnImportVersionAndAPdfIsRefused() {
        Document docx = Document.builder().id(UUID.randomUUID()).userId(USER).filename("essay.docx")
                .mime("application/vnd.openxmlformats-officedocument.wordprocessingml.document").build();
        Document pdf = Document.builder().id(UUID.randomUUID()).userId(USER).filename("a.pdf")
                .mime("application/pdf").build();
        when(documents.findByIdAndUserId(docx.getId(), USER)).thenReturn(Optional.of(docx));
        when(documents.findByIdAndUserId(pdf.getId(), USER)).thenReturn(Optional.of(pdf));
        when(pages.saveAndFlush(any())).thenAnswer(i -> {
            PageDoc p = i.getArgument(0);
            if (p.getId() == null) p.setId(UUID.randomUUID());
            return p;
        });
        var dto = service.create(USER, new PageRequests.CreatePage("Essay", "## One\n\ntext", null, null, null,
                docx.getId(), null, null, null));
        assertThat(dto.origin()).isEqualTo(PageOrigin.IMPORT);
        assertThat(dto.sourceFilename()).isEqualTo("essay.docx");
        assertThat(rows).singleElement().extracting(PageVersion::getReason).isEqualTo(PageVersionReason.IMPORT);
        Throwable t = org.assertj.core.api.Assertions.catchThrowable(() -> service.create(USER,
                new PageRequests.CreatePage(null, "x", null, null, null, pdf.getId(), null, null, null)));
        assertCode(t, 415, "UNSUPPORTED_MEDIA_TYPE");
    }

    @Test
    void anotherPersonsChatDocumentMessageOrPageIsNotFoundOnCreate() {
        UUID id = UUID.randomUUID();
        when(chats.findByIdAndUserId(id, USER)).thenReturn(Optional.empty());
        when(messages.findById(id)).thenReturn(Optional.empty());
        for (var r : List.of(
                new PageRequests.CreatePage(null, null, null, null, id, null, null, null, null),
                new PageRequests.CreatePage(null, null, null, null, null, id, null, null, null),
                new PageRequests.CreatePage(null, null, null, null, null, null, id, null, null),
                new PageRequests.CreatePage(null, null, null, null, null, null, null, id, null),
                new PageRequests.CreatePage(null, null, null, null, null, null, null, null, id))) {
            assertCode(org.assertj.core.api.Assertions.catchThrowable(() -> service.create(USER, r)), 404,
                    "NOT_FOUND");
        }
        verify(pages, never()).saveAndFlush(any());
    }

    @Test
    void createRefusesWhenThePageStorageIsFull() {
        otherStorage = 1024L * 1024 - 8 - 5;
        Throwable t = org.assertj.core.api.Assertions.catchThrowable(() -> service.create(USER, create("abcdef")));
        assertThat(details(t)).containsEntry("quota", "pageStorage");
    }

    private static PageRequests.CreatePage create(String content) {
        return new PageRequests.CreatePage(null, content, null, null, null, null, null, null, null);
    }

    // ------------------------------------------------------------------ small helpers

    @Test
    void searchTreatsWildcardsAsText() {
        assertThat(PageServiceImpl.likePattern(null)).isEqualTo("%");
        assertThat(PageServiceImpl.likePattern("  ")).isEqualTo("%");
        assertThat(PageServiceImpl.likePattern(" 50%_Off! ")).isEqualTo("%50!%!_off!!%");
        assertThat(PageServiceImpl.likePattern("a\\b")).isEqualTo("%a\\b%");
    }

    @Test
    void sourcesAreCheckedAndCopiedField() {
        var ok = PageServiceImpl.sources(JSON.readTree("""
                [{"n":1,"kind":"WEB","title":"A","url":"https://a.example/x","extra":1},
                 {"n":2,"kind":"DOC","title":"B","documentId":"%s"}]""".formatted(UUID.randomUUID())));
        assertThat(ok.get(0).has("extra")).isFalse();
        assertThat(ok.get(1).get("url").isNull()).isTrue();
        for (String bad : List.of("{}", "[{\"n\":1,\"kind\":\"WEB\",\"title\":\"A\",\"url\":\"javascript:x\"}]",
                "[{\"n\":0,\"kind\":\"WEB\",\"title\":\"A\"}]", "[{\"n\":1,\"kind\":\"X\",\"title\":\"A\"}]",
                "[{\"n\":1,\"kind\":\"WEB\",\"title\":\"A\"},{\"n\":1,\"kind\":\"WEB\",\"title\":\"B\"}]")) {
            assertThatThrownBy(() -> PageServiceImpl.sources(JSON.readTree(bad))).as(bad)
                    .isInstanceOf(ApiException.class);
        }
        var many = JsonNodeFactory.instance.arrayNode();
        for (int i = 1; i <= 51; i++) many.addObject().put("n", i).put("kind", "WEB").put("title", "t");
        assertThatThrownBy(() -> PageServiceImpl.sources(many)).isInstanceOf(ApiException.class);
        assertThat(PageServiceImpl.sources(null)).isNull();
    }

    @Test
    void writingProgressCountsReadyItems() {
        assertThat(PageServiceImpl.progress(null)).isNull();
        var p = PageServiceImpl.progress(JSON.readTree("""
                {"items":[{"id":"s1","status":"READY"},{"id":"s2","status":"EMPTY"},{"id":"s3","status":"READY"}]}"""));
        assertThat(p.ready()).isEqualTo(2);
        assertThat(p.total()).isEqualTo(3);
    }

    @Test
    void getShowsChatTitleAndAiBusy() {
        Chat chat = Chat.builder().id(UUID.randomUUID()).userId(USER).title("Biology").build();
        page.setChatId(chat.getId());
        when(chats.findById(chat.getId())).thenReturn(Optional.of(chat));
        when(turns.findOpenByLockKey("page:" + page.getId())).thenReturn(List.of(UUID.randomUUID()));
        var dto = service.get(USER, page.getId());
        assertThat(dto.chatTitle()).isEqualTo("Biology");
        assertThat(dto.aiBusy()).isTrue();
        assertThat(dto.limits().maxContentBytes()).isEqualTo(1024);
        assertThat(dto.writingProgress()).isNull();
    }
}
