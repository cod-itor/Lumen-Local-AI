package com.learnai.harness;

import com.learnai.config.AppProperties;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.UserSettings;
import com.learnai.entity.enums.GuardProfile;
import com.learnai.entity.enums.Task;
import com.learnai.repository.UserSettingsRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

import java.time.Instant;
import java.util.UUID;

/** Builds the `user` and `provider` blocks of internal AI requests (AI_SERVICE.md §4.2). */
@Component
@RequiredArgsConstructor
public class TurnContext {

    private final UserSettingsRepository settings;
    private final ObjectMapper json;
    private final AppProperties props;

    public UserSettings settings(UUID userId) {
        return settings.findById(userId).orElseGet(UserSettings::new);
    }

    public String outputLanguage(HarnessTurn t, UserSettings s) {
        JsonNode r = t.getRequest().path("outputLanguage");
        return r.isString() ? r.asString() : s.getOutputLanguage().name();
    }

    public GuardProfile guardProfile(HarnessTurn t, UserSettings s) {
        if (t.getTask() == Task.EVAL_CASE) return GuardProfile.TEST;
        if (props.harness().forceStrictProfile()) return GuardProfile.STRICT;
        return s.getGuardProfile();
    }

    /**
     * The rule ids switched off for this turn, sent as `disabledRules` to prepare, generate and finalize: none for a
     * Model Test case (scores stay comparable) or while the server does not allow switching (GUARDRAIL_TOGGLES).
     */
    public ArrayNode disabledRules(HarnessTurn t) {
        ArrayNode out = json.createArrayNode();
        if (t.getTask() == Task.EVAL_CASE || !props.harness().guardrailToggles()) return out;
        JsonNode stored = settings(t.getUserId()).getDisabledRules();
        if (stored != null) for (JsonNode id : stored) if (id.isString()) out.add(id.asString());
        return out;
    }

    public ObjectNode user(HarnessTurn t) {
        UserSettings s = settings(t.getUserId());
        ObjectNode u = json.createObjectNode()
                .put("id", t.getUserId().toString())
                .put("timezone", s.getTimezone())
                .put("now", Instant.now().toString())
                .put("outputLanguage", outputLanguage(t, s))
                .put("answerLength", s.getAnswerLength().name())
                .put("guardProfile", guardProfile(t, s).name())
                .put("askBeforeSearch", s.isAskBeforeSearch());
        if (s.getTemperature() == null) u.putNull("temperature");
        else u.put("temperature", s.getTemperature().doubleValue());
        return u;
    }

    /**
     * The prepare {@code user} block: {@link #user} plus {@code customInstructions {aboutMe, howToAnswer}}, null when
     * neither is set and always for a Model Test case. Untrusted user text, never logged; the AI service decides how
     * it enters the prompt.
     */
    public ObjectNode prepareUser(HarnessTurn t) {
        ObjectNode u = user(t);
        UserSettings s = settings(t.getUserId());
        if (t.getTask() == Task.EVAL_CASE || (s.getAboutMe() == null && s.getHowToAnswer() == null)) {
            u.putNull("customInstructions");
        } else {
            u.putObject("customInstructions").put("aboutMe", s.getAboutMe()).put("howToAnswer", s.getHowToAnswer());
        }
        return u;
    }

    public ObjectNode provider(ModelProvider p) {
        ObjectNode o = json.createObjectNode().put("kind", p.getKind().name()).put("model", p.getModel());
        o.set("profile", p.getModelProfile());
        return o;
    }
}
