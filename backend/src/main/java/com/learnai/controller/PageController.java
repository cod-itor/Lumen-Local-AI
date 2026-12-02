package com.learnai.controller;

import com.learnai.dto.request.PageRequests;
import com.learnai.dto.response.PageDtos.PageDto;
import com.learnai.dto.response.PageDtos.PageLimits;
import com.learnai.dto.response.PageDtos.PageSaveResult;
import com.learnai.dto.response.PageDtos.PageSummaryDto;
import com.learnai.dto.response.PageDtos.PageVersionDto;
import com.learnai.dto.response.PageDtos.PageVersionSummaryDto;
import com.learnai.dto.response.PageDtos.VersionResult;
import com.learnai.dto.response.PageResponse;
import com.learnai.ratelimit.RateLimit;
import com.learnai.security.CurrentUser;
import com.learnai.service.PageAiService;
import com.learnai.service.PageFileService;
import com.learnai.service.PageService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** API_CONTRACT §6.13: pages, saves, versions, limits, writing plans, stop and translation. */
@RestController
@RequestMapping("/api/pages")
@RequiredArgsConstructor
public class PageController {

    private final PageService pages;
    private final PageAiService pageAi;
    private final PageFileService pageFiles;
    private final com.learnai.service.DocumentService documents;

    @GetMapping
    public PageResponse<PageSummaryDto> list(@AuthenticationPrincipal CurrentUser user,
                                             @RequestParam(required = false) String q,
                                             @RequestParam(required = false) UUID chatId,
                                             @RequestParam(required = false)
                                             java.util.List<com.learnai.entity.enums.PageOrigin> origin,
                                             @RequestParam(defaultValue = "0") int page,
                                             @RequestParam(defaultValue = "30") int size) {
        return pages.list(user.id(), q, chatId, origin, page, size);
    }

    @PostMapping
    @RateLimit("pages.create")
    @ResponseStatus(HttpStatus.CREATED)
    public PageDto create(@AuthenticationPrincipal CurrentUser user,
                          @Valid @RequestBody PageRequests.CreatePage request) {
        return pages.create(user.id(), request);
    }

    /** {@code ai} is null when the AI service or the model cannot write pages. */
    @GetMapping("/limits")
    public PageLimits limits(@AuthenticationPrincipal CurrentUser user,
                             @RequestParam(required = false) UUID providerId) {
        return pageAi.limits(user.id(), providerId);
    }

    @GetMapping("/{id}")
    public PageDto get(@AuthenticationPrincipal CurrentUser user, @PathVariable UUID id) {
        return pages.get(user.id(), id);
    }

    @PatchMapping("/{id}")
    @RateLimit("pages.save")
    public PageSaveResult save(@AuthenticationPrincipal CurrentUser user, @PathVariable UUID id,
                               @Valid @RequestBody PageRequests.SavePage request) {
        return pages.save(user.id(), id, request);
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@AuthenticationPrincipal CurrentUser user, @PathVariable UUID id,
                       @RequestParam(required = false) Long expectedRevision) {
        pageAi.delete(user.id(), id, expectedRevision);
    }

    @PostMapping("/{id}/writing")
    @RateLimit("pages.create")
    public PageDto startWriting(@AuthenticationPrincipal CurrentUser user, @PathVariable UUID id,
                                @Valid @RequestBody PageRequests.StartWriting request) {
        return pageAi.startWriting(user.id(), id, request);
    }

    @PatchMapping("/{id}/writing")
    public PageDto editWriting(@AuthenticationPrincipal CurrentUser user, @PathVariable UUID id,
                               @Valid @RequestBody PageRequests.EditWriting request) {
        return pages.editWriting(user.id(), id, request);
    }

    /** 201 with the TRANSLATE proposal; with {@code preview: true}, 200 {@code { text }} and nothing stored. */
    @PostMapping("/{id}/translate")
    @RateLimit("pages.translate")
    public ResponseEntity<Object> translate(@AuthenticationPrincipal CurrentUser user, @PathVariable UUID id,
                                            @Valid @RequestBody PageRequests.TranslatePage request) {
        Object out = pageAi.translate(user.id(), id, request);
        return ResponseEntity.status(Boolean.TRUE.equals(request.preview()) ? HttpStatus.OK : HttpStatus.CREATED)
                .body(out);
    }

    /** "Use as a source": the page as a Document (copy); again after a change replaces that document's text. */
    @PostMapping("/{id}/document")
    @RateLimit("documents.upload")
    public ResponseEntity<com.learnai.dto.response.DocumentDto> toDocument(@AuthenticationPrincipal CurrentUser user,
                                                                           @PathVariable UUID id) {
        var copy = documents.fromPage(user.id(), id);
        return ResponseEntity.status(copy.created() ? HttpStatus.CREATED : HttpStatus.OK).body(copy.document());
    }

    /** The saved page as Markdown or Word ({@code format=md|docx}); pending proposals are never in it. */
    @GetMapping("/{id}/export")
    @RateLimit("pages.export")
    public ResponseEntity<byte[]> export(@AuthenticationPrincipal CurrentUser user, @PathVariable UUID id,
                                         @RequestParam(defaultValue = "md") String format) {
        PageFileService.ExportedFile f = pageFiles.export(user.id(), id, format);
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(f.mediaType()))
                .header(HttpHeaders.CONTENT_DISPOSITION,
                        ContentDisposition.attachment().filename(f.filename(), StandardCharsets.UTF_8).build().toString())
                .header(HttpHeaders.CACHE_CONTROL, "no-store")
                .header("X-Content-Type-Options", "nosniff")
                .body(f.bytes());
    }

    @PostMapping("/{id}/ai/stop")
    public PageDto stop(@AuthenticationPrincipal CurrentUser user, @PathVariable UUID id) {
        return pageAi.stop(user.id(), id);
    }

    @GetMapping("/{id}/versions")
    public PageResponse<PageVersionSummaryDto> versions(@AuthenticationPrincipal CurrentUser user,
                                                        @PathVariable UUID id,
                                                        @RequestParam(defaultValue = "0") int page,
                                                        @RequestParam(defaultValue = "30") int size) {
        return pages.versions(user.id(), id, page, size);
    }

    @GetMapping("/{id}/versions/{versionId}")
    public PageVersionDto version(@AuthenticationPrincipal CurrentUser user, @PathVariable UUID id,
                                  @PathVariable UUID versionId) {
        return pages.version(user.id(), id, versionId);
    }

    /** 201 with the new version; 200 with the stored one when that revision is already kept. */
    @PostMapping("/{id}/versions")
    public ResponseEntity<PageVersionSummaryDto> createVersion(@AuthenticationPrincipal CurrentUser user,
                                                               @PathVariable UUID id,
                                                               @Valid @RequestBody PageRequests.CreateVersion request) {
        VersionResult r = pages.createVersion(user.id(), id, request);
        return ResponseEntity.status(r.created() ? HttpStatus.CREATED : HttpStatus.OK).body(r.version());
    }

    @PostMapping("/{id}/versions/{versionId}/restore")
    public PageDto restore(@AuthenticationPrincipal CurrentUser user, @PathVariable UUID id,
                           @PathVariable UUID versionId, @Valid @RequestBody PageRequests.Restore request) {
        return pages.restore(user.id(), id, versionId, request);
    }
}
