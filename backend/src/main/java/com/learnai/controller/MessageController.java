package com.learnai.controller;

import com.learnai.dto.request.MessageRequests;
import com.learnai.dto.response.TranslationDto;
import com.learnai.ratelimit.RateLimit;
import com.learnai.security.CurrentUser;
import com.learnai.service.MessageService;
import io.swagger.v3.oas.annotations.Operation;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

/** API_CONTRACT §6.3: rating and translating one answer. */
@RestController
@RequestMapping("/api/messages")
@RequiredArgsConstructor
public class MessageController {

    private final MessageService messages;

    @Operation(summary = "Rate an answer (thumbs up 1 or down -1, optional reason); replaces an earlier rating")
    @PostMapping("/{id}/feedback")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void feedback(@AuthenticationPrincipal CurrentUser user, @PathVariable UUID id,
                         @Valid @RequestBody MessageRequests.Rate request) {
        messages.rate(user.id(), id, request);
    }

    @Operation(summary = "The answer in English or Khmer (cached in the message's translations)")
    @RateLimit("messages.translate")
    @PostMapping("/{id}/translate")
    public TranslationDto translate(@AuthenticationPrincipal CurrentUser user, @PathVariable UUID id,
                                    @Valid @RequestBody MessageRequests.Translate request) {
        return messages.translate(user.id(), id, request);
    }
}
