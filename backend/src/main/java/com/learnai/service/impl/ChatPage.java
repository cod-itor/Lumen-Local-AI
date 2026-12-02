package com.learnai.service.impl;

import com.learnai.entity.Message;
import com.learnai.entity.enums.MessageRole;
import com.learnai.entity.enums.MessageStatus;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.JsonNodeFactory;
import tools.jackson.databind.node.ObjectNode;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * "Make me a document with everything in this chat": one page from every real answer on the visible branch, one
 * {@code ## question} section per answer in chat order, sources merged and renumbered. Plain code, no model.
 */
final class ChatPage {

    static final int MAX_QUESTION = 120;
    static final String LEFT_OUT = "_Older answers were left out: the page was full._";
    static final String LEFT_OUT_KM = "_ចម្លើយចាស់ៗខ្លះមិនត្រូវបានដាក់បញ្ចូលទេ ព្រោះទំព័រពេញហើយ។_";
    private static final Pattern MARKER = Pattern.compile("\\[(\\d{1,3}(?:[ \\t]*,[ \\t]*\\d{1,3})*)](?![(:])");
    private static final Pattern FENCE = Pattern.compile("^ {0,3}(`{3,}|~{3,})");

    private ChatPage() {
    }

    /** One answer kept for the page, with the question it answers. */
    record Answer(Message answer, String question) {}

    record Built(String content, ArrayNode sources, UUID lastAnswerId) {}

    /**
     * The answers that go on the page, oldest first. {@code path} is the visible branch, oldest first. Left out: other
     * statuses, guard SUPPORT replies, page cards (meta.page) and "in khmer" answers whose source is already in.
     */
    static List<Answer> answers(List<Message> path) {
        Map<UUID, Message> byId = new HashMap<>();
        for (Message m : path) byId.put(m.getId(), m);
        Set<UUID> included = new HashSet<>();
        List<Answer> out = new ArrayList<>();
        for (Message m : path) {
            if (m.getRole() != MessageRole.ASSISTANT) continue;
            if (m.getStatus() != MessageStatus.COMPLETE && m.getStatus() != MessageStatus.STOPPED) continue;
            JsonNode meta = m.getMeta() == null ? JsonNodeFactory.instance.objectNode() : m.getMeta();
            if (meta.hasNonNull("page")) continue;
            if ("SUPPORT".equals(meta.path("guard").path("action").asString(""))) continue;
            String from = meta.path("translatedFrom").asString("");
            if (!from.isEmpty() && included.contains(uuid(from))) continue;
            Message user = m.getParentId() == null ? null : byId.get(m.getParentId());
            included.add(m.getId());
            out.add(new Answer(m, question(user)));
        }
        return out;
    }

    /**
     * The page text: sections from the oldest kept answer on; while it is over {@code maxBytes}, the oldest section is
     * dropped and the page starts with {@link #LEFT_OUT}. Null when no answer is left.
     */
    static Built build(List<Answer> answers, int maxBytes, boolean khmer) {
        for (int from = 0; from < answers.size(); from++) {
            Built b = build(answers.subList(from, answers.size()), from > 0 ? (khmer ? LEFT_OUT_KM : LEFT_OUT) : null);
            if (b.content().getBytes(StandardCharsets.UTF_8).length <= maxBytes || from == answers.size() - 1) return b;
        }
        return null;
    }

    private static Built build(List<Answer> answers, String leftOut) {
        ArrayNode sources = JsonNodeFactory.instance.arrayNode();
        Map<String, Integer> numberOf = new LinkedHashMap<>();
        StringBuilder text = new StringBuilder(leftOut != null ? leftOut + "\n\n" : "");
        for (Answer a : answers) {
            Map<Integer, Integer> renumber = new HashMap<>();
            JsonNode meta = a.answer().getMeta();
            for (JsonNode s : meta == null ? JsonNodeFactory.instance.arrayNode() : meta.path("sources")) {
                JsonNode n = s.path("n");
                String kind = s.path("kind").asString("");
                if (!n.isIntegralNumber() || !(kind.equals("WEB") || kind.equals("DOC"))) continue;
                String key = key(s, kind);
                Integer to = numberOf.get(key);
                if (to == null) {
                    if (sources.size() >= 50) continue;
                    to = sources.size() + 1;
                    numberOf.put(key, to);
                    ArrayNode one = PageServiceImpl.messageSources(JsonNodeFactory.instance.arrayNode()
                            .add(((ObjectNode) s.deepCopy()).put("n", to)));
                    if (one.isEmpty()) {
                        numberOf.remove(key);
                        continue;
                    }
                    sources.add(one.get(0));
                }
                renumber.putIfAbsent(n.intValue(), to);
            }
            String body = body(a.answer());
            if (!text.isEmpty() && !text.toString().endsWith("\n\n")) text.append("\n\n");
            text.append("## ").append(a.question()).append("\n\n").append(renumber(body, renumber).strip());
        }
        Answer last = answers.getLast();
        return new Built(text.toString(), sources, last.answer().getId());
    }

    static String body(Message m) {
        return m.getOriginalContent() != null && !m.getOriginalContent().isBlank() ? m.getOriginalContent()
                : m.getContent() == null ? "" : m.getContent();
    }

    /** The user's question as a heading: English original first, one line, first letter upper-case, ≤ 120 characters. */
    static String question(Message user) {
        String q = user == null ? "" : user.getModelInput() != null && !user.getModelInput().isBlank()
                ? user.getModelInput() : user.getContent() == null ? "" : user.getContent();
        q = q.replaceAll("\\s+", " ").strip().replaceFirst("^#+\\s*", "");
        if (q.isEmpty()) return "Question";
        if (q.codePointCount(0, q.length()) > MAX_QUESTION) {
            q = q.substring(0, q.offsetByCodePoints(0, MAX_QUESTION - 1)).strip() + "…";
        }
        int first = q.codePointAt(0);
        return new String(Character.toChars(Character.toUpperCase(first))) + q.substring(Character.charCount(first));
    }

    /** A Khmer chat: the request that asked for the page is written mostly in Khmer letters. */
    static boolean khmer(String text) {
        if (text == null) return false;
        int km = 0;
        int letters = 0;
        for (int i = 0; i < text.length(); ) {
            int c = text.codePointAt(i);
            if (Character.isLetter(c) || (c >= 0x1780 && c <= 0x17FF)) {
                letters++;
                if (c >= 0x1780 && c <= 0x17FF) km++;
            }
            i += Character.charCount(c);
        }
        return letters > 0 && km * 2 >= letters;
    }

    private static String key(JsonNode s, String kind) {
        if (kind.equals("WEB")) {
            String url = s.path("url").asString("");
            return url.isEmpty() ? "WEB:" + s.path("title").asString("") : "WEB:" + url;
        }
        String chunk = s.path("chunkId").asString("");
        return !chunk.isEmpty() ? "DOC:" + chunk
                : "DOC:" + s.path("documentId").asString("") + "#" + s.path("page").asString("");
    }

    /** [n] and [n, m] outside code fences and code spans get the page's numbers; unknown numbers stay. */
    static String renumber(String text, Map<Integer, Integer> map) {
        if (map.isEmpty()) return text;
        String[] lines = text.split("\n", -1);
        String open = null;
        for (int i = 0; i < lines.length; i++) {
            Matcher f = FENCE.matcher(lines[i]);
            if (open != null) {
                if (f.find() && f.group(1).charAt(0) == open.charAt(0) && f.group(1).length() >= open.length()) open = null;
                continue;
            }
            if (f.find()) {
                open = f.group(1);
                continue;
            }
            lines[i] = renumberLine(lines[i], map);
        }
        return String.join("\n", lines);
    }

    private static String renumberLine(String l, Map<Integer, Integer> map) {
        StringBuilder out = new StringBuilder();
        int i = 0;
        int plain = 0;
        while (i < l.length()) {
            if (l.charAt(i) != '`') {
                i++;
                continue;
            }
            int run = i;
            while (run < l.length() && l.charAt(run) == '`') run++;
            int close = l.indexOf(l.substring(i, run), run);
            if (close < 0) {
                i = run;
                continue;
            }
            out.append(markers(l.substring(plain, i), map)).append(l, i, close + (run - i));
            plain = close + (run - i);
            i = plain;
        }
        return out.append(markers(l.substring(plain), map)).toString();
    }

    private static String markers(String s, Map<Integer, Integer> map) {
        Matcher m = MARKER.matcher(s);
        StringBuilder out = new StringBuilder();
        while (m.find()) {
            List<String> nums = new ArrayList<>();
            for (String part : m.group(1).split(",")) {
                int n = Integer.parseInt(part.strip());
                nums.add(String.valueOf(map.getOrDefault(n, n)));
            }
            m.appendReplacement(out, Matcher.quoteReplacement("[" + String.join(", ", nums) + "]"));
        }
        m.appendTail(out);
        return out.toString();
    }

    private static UUID uuid(String s) {
        try {
            return UUID.fromString(s);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
