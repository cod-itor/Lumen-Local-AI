package com.learnai.service.impl;

import tools.jackson.databind.JsonNode;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Line-level Markdown work for pages (API_CONTRACT §6.13): the title and heading shift of an imported file (rule
 * R5) and the Markdown export. Only ATX headings and code fences are recognised; nothing else is parsed.
 */
final class PageMarkdown {

    static final String FRONT_MATTER = "FRONT_MATTER";
    private static final Pattern HEADING = Pattern.compile("^( {0,3})(#{1,6})(?=[ \\t]|$)(.*)$");
    private static final Pattern FENCE = Pattern.compile("^ {0,3}(`{3,}|~{3,})");
    private static final Pattern SOURCES_HEADING =
            Pattern.compile("^ {0,3}##[ \\t]+sources[ \\t]*#*[ \\t]*$", Pattern.CASE_INSENSITIVE);
    /** {@code [1]} or {@code [2, 3]}, not a link text {@code [1](…)} or a reference definition {@code [1]:}. */
    private static final Pattern MARKER = Pattern.compile("\\[(\\d{1,3}(?:[ \\t]*,[ \\t]*\\d{1,3})*)](?![(:])");
    private static final int MAX_TITLE = 200;

    private PageMarkdown() {
    }

    /** An imported file: the title is taken out of the text, the body's top heading level becomes {@code ##}. */
    record Imported(String title, String text) {}

    /** The {@code ## } headings outside code fences: the page's sections as the AI numbers them (1 = the first). */
    static int sectionCount(String content) {
        if (content == null) return 0;
        int count = 0;
        String open = null;
        for (String l : content.split("\n", -1)) {
            Matcher f = FENCE.matcher(l);
            if (open != null) {
                if (f.find() && f.group(1).charAt(0) == open.charAt(0) && f.group(1).length() >= open.length()) open = null;
                continue;
            }
            if (f.find()) {
                open = f.group(1);
                continue;
            }
            Matcher h = HEADING.matcher(l);
            if (h.matches() && h.group(2).length() == 2) count++;
        }
        return count;
    }

    /** BOM removed, CRLF (and a lone CR) to LF. */
    static String normalizeLines(String s) {
        if (s.startsWith("﻿")) s = s.substring(1);
        return s.replace("\r\n", "\n").replace('\r', '\n');
    }

    /** YAML front matter at the very top ({@code ---} … {@code ---} or {@code ...}), or null when there is none. */
    static String withoutFrontMatter(String s) {
        if (!s.startsWith("---\n")) return null;
        String[] lines = s.split("\n", -1);
        for (int i = 1; i < lines.length; i++) {
            String l = lines[i].stripTrailing();
            if (l.equals("---") || l.equals("...")) {
                return String.join("\n", List.of(lines).subList(i + 1, lines.length));
            }
        }
        return null;
    }

    /** R5: the first level-1 heading becomes the title; the remaining headings are shifted so the top one is {@code ##}. */
    static Imported importMarkdown(String s) {
        List<String> lines = new ArrayList<>(List.of(s.split("\n", -1)));
        boolean[] code = codeLines(lines);
        String title = null;
        for (int i = 0; i < lines.size(); i++) {
            Matcher m = HEADING.matcher(lines.get(i));
            if (code[i] || !m.matches() || m.group(2).length() != 1) continue;
            String t = headingText(m.group(3));
            if (t.isEmpty()) continue;
            title = t.codePointCount(0, t.length()) > MAX_TITLE
                    ? t.substring(0, t.offsetByCodePoints(0, MAX_TITLE)).strip() : t;
            lines.remove(i);
            code = codeLines(lines);
            break;
        }
        int top = 7;
        for (int i = 0; i < lines.size(); i++) {
            Matcher m = HEADING.matcher(lines.get(i));
            if (!code[i] && m.matches()) top = Math.min(top, m.group(2).length());
        }
        int shift = top == 7 ? 0 : 2 - top;
        if (shift != 0) {
            for (int i = 0; i < lines.size(); i++) {
                Matcher m = HEADING.matcher(lines.get(i));
                if (code[i] || !m.matches()) continue;
                int level = Math.clamp(m.group(2).length() + shift, 2, 6);
                lines.set(i, m.group(1) + "#".repeat(level) + m.group(3));
            }
        }
        String text = String.join("\n", lines);
        return new Imported(title, title == null ? text : text.replaceFirst("^\n+", ""));
    }

    /** §6.13 export: {@code # title}, a blank line, the content (no title line when it starts with a level-1 heading). */
    static String export(String title, String content, List<JsonNode> sources) {
        StringBuilder b = new StringBuilder();
        if (!startsWithH1(content)) b.append("# ").append(title.strip()).append("\n\n");
        b.append(content);
        if (!sources.isEmpty()) {
            if (!content.isEmpty() && !content.endsWith("\n")) b.append('\n');
            b.append("\n## Sources\n\n");
            for (JsonNode s : sources) b.append(sourceLine(s)).append('\n');
        } else if (!content.isEmpty() && !content.endsWith("\n")) {
            b.append('\n');
        }
        return b.toString();
    }

    /**
     * The sources to list: only when the content has {@code [n]} markers and no {@code ## Sources} heading, and only
     * the numbers still in the text, in number order.
     */
    static List<JsonNode> sourcesToList(String content, JsonNode sources) {
        if (sources == null || !sources.isArray() || sources.isEmpty()) return List.of();
        List<String> lines = List.of(content.split("\n", -1));
        boolean[] code = codeLines(lines);
        Set<Integer> used = new TreeSet<>();
        for (int i = 0; i < lines.size(); i++) {
            if (code[i]) continue;
            if (SOURCES_HEADING.matcher(lines.get(i)).matches()) return List.of();
            Matcher m = MARKER.matcher(lines.get(i));
            while (m.find()) {
                for (String n : m.group(1).split(",")) used.add(Integer.parseInt(n.strip()));
            }
        }
        List<JsonNode> out = new ArrayList<>();
        for (int n : used) {
            for (JsonNode s : sources) {
                if (s.path("n").asInt(-1) == n) {
                    out.add(s);
                    break;
                }
            }
        }
        return out;
    }

    static boolean startsWithH1(String content) {
        for (String l : content.split("\n", -1)) {
            if (l.isBlank()) continue;
            Matcher m = HEADING.matcher(l);
            return m.matches() && m.group(2).length() == 1;
        }
        return false;
    }

    private static String sourceLine(JsonNode s) {
        String title = s.path("title").asString("").strip();
        String url = s.path("url").isString() ? s.get("url").asString().strip() : "";
        int n = s.path("n").asInt();
        if (title.isEmpty()) title = url.isEmpty() ? "Source " + n : url;
        if (url.isEmpty()) return n + ". " + title;
        String target = url.matches(".*[\\s()<>].*") ? "<" + url.replace("<", "%3C").replace(">", "%3E") + ">" : url;
        return n + ". [" + title.replace("\\", "\\\\").replace("[", "\\[").replace("]", "\\]") + "](" + target + ")";
    }

    private static String headingText(String rest) {
        return rest.strip().replaceFirst("(^|[ \\t]+)#+$", "").strip();
    }

    private static final Pattern REF_DEF = Pattern.compile("^ {0,3}\\[[^\\]]+]:[ \\t]*(<[^>\\n]*>|\\S+).*$");
    private static final Pattern AUTOLINK = Pattern.compile("<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\\s<>]*)>");

    /**
     * Imported text only links to http, https and mailto: any other link target ({@code javascript:}, {@code data:},
     * relative paths, entity-encoded schemes) is dropped, keeping the link text. Code blocks and code spans are not
     * changed; raw HTML stays literal text (the page view never renders HTML).
     */
    static String safeLinks(String s) {
        List<String> lines = new ArrayList<>(List.of(s.split("\n", -1)));
        boolean[] code = codeLines(lines);
        List<String> out = new ArrayList<>(lines.size());
        for (int i = 0; i < lines.size(); i++) {
            String l = lines.get(i);
            if (code[i]) {
                out.add(l);
                continue;
            }
            Matcher d = REF_DEF.matcher(l);
            if (d.matches()) {
                if (allowedTarget(d.group(1))) out.add(l);
                continue;
            }
            out.add(safeInlineLinks(l));
        }
        return String.join("\n", out);
    }

    static boolean allowedTarget(String target) {
        String t = target.startsWith("<") && target.endsWith(">") ? target.substring(1, target.length() - 1) : target;
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < t.length(); i++) if (t.charAt(i) > ' ' && t.charAt(i) != 0x7f) b.append(t.charAt(i));
        String n = b.toString().toLowerCase(java.util.Locale.ROOT);
        return n.startsWith("https://") || n.startsWith("http://") || (n.startsWith("mailto:") && n.length() > 7);
    }

    /** One line outside code blocks; code spans (matching backtick runs) are copied as they are. */
    private static String safeInlineLinks(String l) {
        StringBuilder out = new StringBuilder();
        int i = 0;
        int textFrom = 0;
        while (i < l.length()) {
            char c = l.charAt(i);
            if (c == '`') {
                int run = i;
                while (run < l.length() && l.charAt(run) == '`') run++;
                String ticks = l.substring(i, run);
                int close = l.indexOf(ticks, run);
                while (close >= 0 && close + ticks.length() < l.length() && l.charAt(close + ticks.length()) == '`') {
                    close = l.indexOf(ticks, close + ticks.length() + 1);
                }
                i = close < 0 ? run : close + ticks.length();
                continue;
            }
            if (c == '\\') {
                i += 2;
                continue;
            }
            if (c == ']' && i + 1 < l.length() && l.charAt(i + 1) == '(') {
                int end = destinationEnd(l, i + 2);
                int open = openBracket(l, i, textFrom);
                if (end > 0 && open >= 0) {
                    String inner = l.substring(i + 2, end - 1).strip();
                    String target = inner.startsWith("<") ? inner.substring(0, inner.indexOf('>') + 1)
                            : inner.split("[ \\t]", 2)[0];
                    if (!allowedTarget(target)) {
                        int from = open > 0 && l.charAt(open - 1) == '!' ? open - 1 : open;
                        out.append(l, textFrom, from).append(l, open + 1, i);
                        textFrom = end;
                    }
                    i = end;
                    continue;
                }
            }
            if (c == '<') {
                Matcher a = AUTOLINK.matcher(l).region(i, l.length());
                if (a.lookingAt()) {
                    if (!allowedTarget(a.group(1))) {
                        out.append(l, textFrom, i).append(a.group(1));
                        textFrom = a.end();
                    }
                    i = a.end();
                    continue;
                }
            }
            i++;
        }
        return out.append(l, textFrom, l.length()).toString();
    }

    /** The index after the closing ')' of an inline link destination starting at {@code from}, or -1. */
    private static int destinationEnd(String l, int from) {
        int depth = 0;
        boolean angle = false;
        boolean quote = false;
        for (int i = from; i < l.length(); i++) {
            char c = l.charAt(i);
            if (c == '\\') {
                i++;
            } else if (quote) {
                if (c == '"') quote = false;
            } else if (angle) {
                if (c == '>') angle = false;
            } else if (c == '<' && i == from) {
                angle = true;
            } else if (c == '"') {
                quote = true;
            } else if (c == '(') {
                depth++;
            } else if (c == ')') {
                if (depth == 0) return i + 1;
                depth--;
            }
        }
        return -1;
    }

    /** The '[' that opens the link text ending at {@code close}, not before {@code min}, or -1. */
    private static int openBracket(String l, int close, int min) {
        int depth = 0;
        for (int i = close - 1; i >= min; i--) {
            char c = l.charAt(i);
            if (i > 0 && l.charAt(i - 1) == '\\') continue;
            if (c == ']') depth++;
            else if (c == '[') {
                if (depth == 0) return i;
                depth--;
            }
        }
        return -1;
    }

    /** true for each line inside a fenced code block (fence lines included). */
    private static boolean[] codeLines(List<String> lines) {
        boolean[] code = new boolean[lines.size()];
        String open = null;
        for (int i = 0; i < lines.size(); i++) {
            Matcher m = FENCE.matcher(lines.get(i));
            if (open == null) {
                if (m.find()) {
                    open = m.group(1);
                    code[i] = true;
                }
            } else {
                code[i] = true;
                if (m.find() && m.group(1).charAt(0) == open.charAt(0) && m.group(1).length() >= open.length()
                        && lines.get(i).strip().length() == m.group(1).length()) {
                    open = null;
                }
            }
        }
        return code;
    }
}
