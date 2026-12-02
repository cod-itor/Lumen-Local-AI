package com.learnai.client;

import com.learnai.exception.ApiException;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;

import java.util.Map;

/**
 * The AI service's feature flags (`/capabilities` → `features`, API_CONTRACT §4.11) and the refusal for a feature
 * that is off. `setup.sh` lets a person skip features, so work for a missing one is refused before it starts.
 * A flag is also false while the program it needs is installed but not answering (`featureReasons`: notRunning);
 * that refusal says to run ./start.sh instead of ./setup.sh (shared rules, Amendment 1).
 */
@Component
@RequiredArgsConstructor
public class AiFeatures {

    public static final String NOT_INSTALLED = "notInstalled";
    public static final String NOT_RUNNING = "notRunning";

    public enum Feature {
        HOST_CHAT("hostChat", "Chat with the built-in model", "The built-in chat model is not installed on this "
                + "computer. Run ./setup.sh and tick Chat with the built-in model, or add your own model in Settings → "
                + "Models."),
        DOCUMENTS("documents", "Documents",
                "Documents are not installed on this computer. Run ./setup.sh and tick Documents."),
        WEB_SEARCH("webSearch", "Web search",
                "Web search is not installed on this computer. Run ./setup.sh and tick Web search."),
        VOICE("voice", null,
                "Voice input is not installed on this computer. Run ./setup.sh and tick Voice input, English."),
        IMAGES("images", null,
                "Image generation is not installed on this computer. Run ./setup.sh and tick Image generation."),
        BG_REMOVAL("bgRemoval", null,
                "Background removal is not installed on this computer. Run ./setup.sh and tick Background removal."),
        TRANSLATION("translation", null,
                "Khmer translation is not installed on this computer. Run ./setup.sh and tick Khmer translation.");

        public final String key;
        /** The name in a "not running" message; null for a feature that needs no running program (files only). */
        public final String title;
        /** The "not installed" message. */
        public final String message;

        Feature(String key, String title, String message) {
            this.key = key;
            this.title = title;
            this.message = message;
        }
    }

    private final AiServiceClient ai;

    /** `/capabilities` (cached 10 s), or null while the AI service cannot be reached. */
    public JsonNode capabilitiesOrNull() {
        try {
            return ai.capabilities();
        } catch (AiServiceException e) {
            return null;
        }
    }

    /** The flag in a `/capabilities` answer already read; a key an older AI service does not send counts as off. */
    public static boolean on(JsonNode capabilities, Feature f) {
        return capabilities.path("features").path(f.key).asBoolean(false);
    }

    /** The flag as reported now. Throws AI_SERVICE_UNAVAILABLE when the AI service cannot be reached. */
    public boolean isOn(Feature f) {
        return on(ai.capabilities(), f);
    }

    /** True only when the AI service answers and reports the feature off; false while it cannot be reached. */
    public boolean knownOff(Feature f) {
        JsonNode caps = capabilitiesOrNull();
        return caps != null && !on(caps, f);
    }

    /** 503 FEATURE_UNAVAILABLE when the feature is off; AI_SERVICE_UNAVAILABLE when the AI service is down. */
    public void require(Feature f) {
        require(f, "");
    }

    /** The same, with words before the message (what needs the feature). */
    public void require(Feature f, String prefix) {
        JsonNode caps = ai.capabilities();
        if (!on(caps, f)) throw unavailable(f, caps, prefix);
    }

    /** 503 FEATURE_UNAVAILABLE when a reachable AI service reports the feature off; nothing while it is down. */
    public void requireIfKnown(Feature f) {
        JsonNode caps = capabilitiesOrNull();
        if (caps != null && !on(caps, f)) throw unavailable(f, caps);
    }

    /** The same, but only when the feature is not installed: a feature whose program is not running passes. */
    public void requireInstalledIfKnown(Feature f) {
        JsonNode caps = capabilitiesOrNull();
        if (caps != null && !on(caps, f) && !NOT_RUNNING.equals(reason(caps, f))) throw unavailable(f, caps);
    }

    /**
     * Why the flag is false: notRunning only for a feature that needs a running program and when the AI service says
     * so (`featureReasons`); otherwise (no map, no key, an older AI service, a file-only feature) notInstalled.
     */
    public static String reason(JsonNode capabilities, Feature f) {
        String r = capabilities == null ? null : capabilities.path("featureReasons").path(f.key).asString(null);
        return f.title != null && NOT_RUNNING.equals(r) ? NOT_RUNNING : NOT_INSTALLED;
    }

    /**
     * The user-facing text for a feature that is off. Host chat and Documents need Ollama. Web search needs Ollama
     * and the search service and the map does not say which one is down: Documents on means Ollama answers (the
     * search service then), Documents not running means Ollama; otherwise the text names neither.
     */
    public static String message(Feature f, JsonNode capabilities) {
        if (!NOT_RUNNING.equals(reason(capabilities, f))) return f.message;
        String program = "Ollama";
        if (f == Feature.WEB_SEARCH) {
            if (on(capabilities, Feature.DOCUMENTS)) program = "the search service";
            else if (!NOT_RUNNING.equals(reason(capabilities, Feature.DOCUMENTS))) program = "a program it needs";
        }
        return f.title + " cannot be used right now because " + program + " is not running. Run ./start.sh in the "
                + "Lumen folder.";
    }

    /** The refusal with the reason read from `/capabilities` (null = not known: notInstalled). */
    public static ApiException unavailable(Feature f, JsonNode capabilities) {
        return unavailable(f, capabilities, "");
    }

    /** The same with words before the message (e.g. what needs the feature). */
    public static ApiException unavailable(Feature f, JsonNode capabilities, String prefix) {
        return new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "FEATURE_UNAVAILABLE",
                prefix + message(f, capabilities), details(f.key, reason(capabilities, f)));
    }

    /** `details` of a feature refusal: `{ feature, reason }` (API_CONTRACT §3.2). */
    public static Map<String, Object> details(String feature, String reason) {
        return Map.of("feature", feature, "reason", NOT_RUNNING.equals(reason) ? NOT_RUNNING : NOT_INSTALLED);
    }
}
