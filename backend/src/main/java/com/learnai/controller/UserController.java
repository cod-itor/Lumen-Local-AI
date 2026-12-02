package com.learnai.controller;

import com.learnai.dto.request.DeleteAccountRequest;
import com.learnai.dto.response.UsageDto;
import com.learnai.ratelimit.RateLimit;
import com.learnai.security.CookieService;
import com.learnai.security.CurrentUser;
import com.learnai.service.AccountDataService;
import com.learnai.service.UserService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

import java.nio.charset.StandardCharsets;
import java.util.UUID;

@Tag(name = "Users")
@RestController
@RequestMapping("/api/users")
@RequiredArgsConstructor
public class UserController {

    private final UserService userService;
    private final CookieService cookies;
    private final AccountDataService accountData;

    @Operation(summary = "What my account uses: stored bytes against the limit, and counts")
    @GetMapping("/me/usage")
    public UsageDto usage(@AuthenticationPrincipal CurrentUser user) {
        return accountData.usage(user.id());
    }

    @Operation(summary = "Download all my data as one zip, written to the response file by file")
    @GetMapping("/me/export")
    @RateLimit("users.export")
    public ResponseEntity<StreamingResponseBody> export(@AuthenticationPrincipal CurrentUser user) {
        UUID id = user.id();
        String name = accountData.exportFilename(id);
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType("application/zip"))
                .header(HttpHeaders.CONTENT_DISPOSITION,
                        ContentDisposition.attachment().filename(name, StandardCharsets.UTF_8).build().toString())
                .header(HttpHeaders.CACHE_CONTROL, "no-store")
                .header("X-Content-Type-Options", "nosniff")
                .body(out -> accountData.export(id, out));
    }

    @Operation(summary = "Delete my account and all my data")
    @DeleteMapping("/me")
    public ResponseEntity<Void> deleteMe(@AuthenticationPrincipal CurrentUser user,
                                         @Valid @RequestBody DeleteAccountRequest body, HttpServletResponse res) {
        userService.deleteAccount(user.id(), body.password());
        cookies.clearSession(res);
        return ResponseEntity.noContent().build();
    }
}
