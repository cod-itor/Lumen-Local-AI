package com.learnai.harness;

import com.learnai.entity.Chat;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.PageDoc;
import com.learnai.entity.enums.Tab;
import com.learnai.repository.PageDocRepository;
import com.learnai.service.PageService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

import java.util.UUID;

/** The chat link of a MESSAGE turn (API_CONTRACT §6.13 "Chat link"): the `pages` block of the prepare request. */
@Component
@RequiredArgsConstructor
public class PageLink {

    /** `open.markdown`: the first 60,000 characters of the page. */
    static final int MARKDOWN_CHARS = 60_000;

    private final PageDocRepository pages;
    private final PageService pageService;
    private final ObjectMapper json;

    /**
     * `{ mode, canCreate, open }`. A Documents chat never opens a page (NEVER); EDIT whose page is gone meanwhile is
     * sent as NEVER with `open` null.
     */
    public ObjectNode prepareBlock(HarnessTurn t, Chat chat) {
        JsonNode link = t.getRequest() == null ? null : t.getRequest().path("page");
        String mode = link == null ? "AUTO" : link.path("mode").asString("AUTO");
        if (chat.getTab() == Tab.DOCS) mode = "NEVER";
        PageDoc open = null;
        if ("EDIT".equals(mode)) {
            UUID pageId = parse(link.path("pageId").asString(null));
            open = pageId == null ? null : pages.findByIdAndUserId(pageId, t.getUserId()).orElse(null);
            if (open == null) mode = "NEVER";
        }
        ObjectNode b = json.createObjectNode().put("mode", mode)
                .put("canCreate", !"NEVER".equals(mode) && pageService.canCreate(t.getUserId()));
        if (open == null) {
            b.putNull("open");
            return b;
        }
        String md = open.getContent();
        boolean cut = md.codePointCount(0, md.length()) > MARKDOWN_CHARS;
        if (cut) md = md.substring(0, md.offsetByCodePoints(0, MARKDOWN_CHARS));
        ObjectNode o = b.putObject("open").put("id", open.getId().toString()).put("title", open.getTitle())
                .put("markdown", md).put("truncated", cut).put("hasSelection", link.path("hasSelection").asBoolean(false));
        if (link.path("cursorSection").isNumber()) o.put("cursorSection", link.path("cursorSection").asInt());
        else o.putNull("cursorSection");
        if (link.path("section").isNumber()) o.put("section", link.path("section").asInt());
        else o.putNull("section");
        return b;
    }

    /** The page id of an EDIT-mode turn, or null. */
    static UUID editPageId(HarnessTurn t) {
        JsonNode link = t.getRequest() == null ? null : t.getRequest().path("page");
        return link == null ? null : parse(link.path("pageId").asString(null));
    }

    private static UUID parse(String s) {
        try {
            return s == null ? null : UUID.fromString(s);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
