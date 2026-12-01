package com.learnai.service.impl;

import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.config.AppProperties;
import com.learnai.dto.request.UpdateRulesRequest;
import com.learnai.dto.response.RulesDto;
import com.learnai.entity.UserSettings;
import com.learnai.exception.ApiException;
import com.learnai.repository.UserRepository;
import com.learnai.repository.UserSettingsRepository;
import com.learnai.service.RulesService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * The rules panel (API_CONTRACT §4.12, §6.12). The list is the AI service's catalogue, never a copy kept here;
 * the switches are stored per account in `user_settings.disabled_rules` and sent with every turn as
 * `disabledRules` (TurnContext). The AI service is the authority: it ignores locked and unknown ids on its side as well.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class RulesServiceImpl implements RulesService {

    static final Duration CATALOG_TTL = Duration.ofSeconds(60);

    private final AiServiceClient ai;
    private final UserSettingsRepository settingsRepo;
    private final UserRepository users;
    private final AppProperties props;
    private final TransactionTemplate tx;
    private final ObjectMapper json;

    private volatile JsonNode catalog;
    private volatile Instant catalogAt = Instant.EPOCH;

    @Override
    public RulesDto get(UUID userId) {
        JsonNode c = catalog();
        UserSettings s = tx.execute(st -> load(userId));
        return toDto(s, c);
    }

    @Override
    public RulesDto update(UUID userId, UpdateRulesRequest req) {
        if (!props.harness().guardrailToggles()) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "Rules cannot be switched off on this server.");
        }
        JsonNode c = catalog(); // before the transaction: no row is held while the AI service answers
        Set<String> wanted = new LinkedHashSet<>(req.disabled());
        Map<String, JsonNode> rules = rules(c);
        List<String> unknown = new ArrayList<>();
        List<String> locked = new ArrayList<>();
        for (String id : wanted) {
            JsonNode r = rules.get(id);
            if (r == null) unknown.add(id);
            else if (r.path("locked").asBoolean(false)) locked.add(id);
        }
        if (!unknown.isEmpty() || !locked.isEmpty()) {
            String reason = !unknown.isEmpty() ? "disabled contains rules that do not exist"
                    : "disabled contains rules that cannot be switched off";
            throw new ApiException(HttpStatus.BAD_REQUEST, "VALIDATION_ERROR", reason,
                    Map.of("fields", Map.of("disabled", reason), "unknown", unknown, "locked", locked));
        }
        UserSettings saved = tx.execute(st -> {
            UserSettings s = load(userId);
            ArrayNode ids = json.createArrayNode();
            wanted.forEach(ids::add);
            s.setDisabledRules(ids);
            return settingsRepo.save(s);
        });
        return toDto(saved, c);
    }

    /** The catalogue, kept 60 s and fetched again as soon as the AI service reports another rules version. */
    JsonNode catalog() {
        JsonNode c = catalog;
        if (c != null && catalogAt.isAfter(Instant.now().minus(CATALOG_TTL)) && sameVersion(c)) return c;
        c = ai.rulesCatalog();
        if (!c.path("groups").isArray()) {
            log.warn("the AI service answered /rules/catalog without groups");
            throw AiServiceException.unavailable();
        }
        catalog = c;
        catalogAt = Instant.now();
        return c;
    }

    private boolean sameVersion(JsonNode c) {
        try {
            String now = ai.capabilities().path("rulesVersion").asString(null);
            return now == null || now.equals(c.path("rulesVersion").asString(null));
        } catch (AiServiceException e) {
            return true; // the next catalogue call reports the AI service down; keep what we have until then
        }
    }

    private static Map<String, JsonNode> rules(JsonNode c) {
        Map<String, JsonNode> out = new LinkedHashMap<>();
        for (JsonNode g : c.path("groups")) {
            for (JsonNode r : g.path("rules")) if (r.path("id").isString()) out.put(r.get("id").asString(), r);
        }
        return out;
    }

    private RulesDto toDto(UserSettings s, JsonNode c) {
        boolean canSwitch = props.harness().guardrailToggles();
        Map<String, JsonNode> rules = rules(c);
        // Only stored ids that are switchable rules now count as off; nothing is off while switching is not allowed.
        List<String> disabled = new ArrayList<>();
        if (canSwitch && s.getDisabledRules() != null) {
            for (JsonNode id : s.getDisabledRules()) {
                JsonNode r = id.isString() ? rules.get(id.asString()) : null;
                if (r != null && !r.path("locked").asBoolean(false) && !disabled.contains(id.asString())) {
                    disabled.add(id.asString());
                }
            }
        }
        List<RulesDto.Group> groups = new ArrayList<>();
        for (JsonNode g : c.path("groups")) {
            List<RulesDto.Rule> list = new ArrayList<>();
            for (JsonNode r : g.path("rules")) {
                if (!r.path("id").isString()) continue;
                String id = r.get("id").asString();
                boolean locked = r.path("locked").asBoolean(false);
                list.add(new RulesDto.Rule(id, localized(r.path("title")), localized(r.path("description")), locked,
                        locked ? localized(r.path("lockedReason")) : null, !disabled.contains(id)));
            }
            groups.add(new RulesDto.Group(g.path("id").asString(""), localized(g.path("title")),
                    localized(g.path("description")), list));
        }
        return new RulesDto(canSwitch, disabled, groups, c.path("rulesVersion").asString(null));
    }

    /** `{ EN, KM }`; a plain string is used for both. */
    private static Map<String, String> localized(JsonNode n) {
        if (n.isString()) return Map.of("EN", n.asString(), "KM", n.asString());
        String en = n.path("EN").asString(""), km = n.path("KM").asString("");
        return Map.of("EN", en, "KM", km.isEmpty() ? en : km);
    }

    private UserSettings load(UUID userId) {
        return settingsRepo.findById(userId).orElseGet(() -> settingsRepo.save(UserSettings.builder()
                .user(users.findById(userId).orElseThrow(ApiException::unauthenticated)).build()));
    }
}
