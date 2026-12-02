package com.learnai.harness;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

import java.util.Set;
import java.util.regex.Pattern;

/**
 * A `status` event of the AI service as the client gets it (API_CONTRACT §5.1 StatusEvent): `stage`, `detail` and
 * the optional `web` view of a search, known keys only and within the caps. Titles and domains are untrusted page text.
 */
final class StatusRelay {

    static final int MAX_RESULTS = 8;
    static final int MAX_TITLE = 120;
    /** The longest search query a person can approve or edit (§6.4 approval, EDIT 1–200 chars). */
    static final int MAX_QUERY = 200;
    /** The longest host name DNS allows. */
    static final int MAX_DOMAIN = 253;
    private static final Set<String> PAGE_STATES = Set.of("OPENING", "READ", "SKIPPED");
    /** TurnStage (API_CONTRACT §4). */
    private static final Set<String> STAGES = Set.of("CHECKING_INPUT", "TRANSLATING_INPUT", "ROUTING", "RETRIEVING",
            "SEARCHING", "READING", "BUILDING_PROMPT", "QUEUED", "GENERATING", "CHECKING_OUTPUT", "VERIFYING_SOURCES",
            "TRANSLATING_OUTPUT", "SAVING", "LOADING_MODEL");
    /** Invisible format characters (bidi overrides and isolates, zero-width characters) and the tag characters. */
    private static final Pattern INVISIBLE = Pattern.compile("[\\p{Cf}\\x{E0000}-\\x{E007F}]+");
    /** Control characters, line and paragraph separators and white space: each run becomes one space. */
    private static final Pattern BREAK_OR_SPACE = Pattern.compile("[\\p{Cc}\\p{Zl}\\p{Zp}\\s]+");
    private static final Pattern HOST_NAME = Pattern.compile(
            "(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*");

    private StatusRelay() {}

    static ObjectNode publicStatus(JsonNode d, ObjectMapper json) {
        ObjectNode out = json.createObjectNode();
        if (d.path("stage").isString() && STAGES.contains(d.get("stage").asString())) {
            out.put("stage", d.get("stage").asString());
        }
        if (d.path("detail").isString()) out.put("detail", d.get("detail").asString());
        ObjectNode web = web(d.path("web"), json);
        if (web != null) out.set("web", web);
        return out;
    }

    private static ObjectNode web(JsonNode w, ObjectMapper json) {
        if (!w.isObject()) return null;
        ObjectNode out = json.createObjectNode();
        if (w.path("query").isString()) out.put("query", text(w.get("query"), MAX_QUERY));
        if (w.path("results").isArray()) {
            // Every entry is kept (up to the cap) so that `page.index` still points at the right row.
            ArrayNode results = out.putArray("results");
            for (JsonNode r : w.get("results")) {
                if (results.size() == MAX_RESULTS) break;
                results.addObject().put("title", text(r.path("title"), MAX_TITLE))
                        .put("domain", domain(r.path("domain")));
            }
        }
        JsonNode p = w.path("page");
        if (p.isObject() && p.path("index").isIntegralNumber() && p.path("total").isIntegralNumber()
                && p.path("state").isString() && PAGE_STATES.contains(p.get("state").asString())
                && 0 <= p.get("index").asLong() && p.get("index").asLong() < p.get("total").asLong()
                && p.get("total").asLong() <= MAX_RESULTS) {
            out.putObject("page").put("index", p.get("index").asInt()).put("total", p.get("total").asInt())
                    .put("title", text(p.path("title"), MAX_TITLE)).put("domain", domain(p.path("domain")))
                    .put("state", p.get("state").asString());
        }
        return out.isEmpty() ? null : out;
    }

    /**
     * Plain text: invisible format and tag characters removed; control characters, line breaks and runs of white
     * space become one space; at most `max` characters.
     */
    static String text(JsonNode n, int max) {
        if (!n.isString()) return "";
        String s = INVISIBLE.matcher(n.asString()).replaceAll("");
        s = BREAK_OR_SPACE.matcher(s).replaceAll(" ").strip();
        return s.codePointCount(0, s.length()) <= max ? s : s.substring(0, s.offsetByCodePoints(0, max)).strip();
    }

    /** A valid host name (ASCII labels, as in a URL), else "". */
    static String domain(JsonNode n) {
        String s = text(n, MAX_DOMAIN);
        return HOST_NAME.matcher(s).matches() ? s : "";
    }
}
