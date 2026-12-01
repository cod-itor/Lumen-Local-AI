package com.learnai.controller;

import com.learnai.dto.request.UpdateRulesRequest;
import com.learnai.dto.response.RulesDto;
import com.learnai.security.CurrentUser;
import com.learnai.service.RulesService;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@Tag(name = "Rules", description = "The rules panel: every harness rule, and switching rules off to test a model")
@RestController
@RequestMapping("/api/rules")
@RequiredArgsConstructor
public class RulesController {

    private final RulesService rulesService;

    @GetMapping
    public RulesDto get(@AuthenticationPrincipal CurrentUser user) {
        return rulesService.get(user.id());
    }

    @PatchMapping
    public RulesDto update(@AuthenticationPrincipal CurrentUser user, @Valid @RequestBody UpdateRulesRequest body) {
        return rulesService.update(user.id(), body);
    }
}
