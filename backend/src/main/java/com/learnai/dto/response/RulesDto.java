package com.learnai.dto.response;

import com.fasterxml.jackson.annotation.JsonInclude;

import java.util.List;
import java.util.Map;

/**
 * The rules panel (API_CONTRACT §4.12, §6.12): every rule the harness applies, from the AI service's catalogue,
 * with this account's switches. Titles and descriptions are `{ EN, KM }`.
 */
public record RulesDto(boolean canSwitch, List<String> disabled, List<Group> groups, String rulesVersion) {

    public record Group(String id, Map<String, String> title, Map<String, String> description, List<Rule> rules) {}

    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record Rule(String id, Map<String, String> title, Map<String, String> description, boolean locked,
                       Map<String, String> lockedReason, boolean enabled) {}
}
