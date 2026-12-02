package com.learnai.harness.task;

import com.learnai.dto.request.HarnessTurnRequest;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.PageDoc;
import com.learnai.entity.enums.Task;
import com.learnai.repository.PageDocRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

import java.util.UUID;

/** PAGE_OUTLINE (API_CONTRACT §6.13): the outline of a page being written; sets writing.title and writing.items. */
@Component
@RequiredArgsConstructor
public class PageOutlineTaskHandler implements TaskHandler {

    public record Data(UUID pageId, JsonNode writing) {}

    private final PageTargets targets;
    private final PageDocRepository pages;
    private final ObjectMapper json;

    @Override
    public Task task() {
        return Task.PAGE_OUTLINE;
    }

    @Override
    public Target target(UUID userId, HarnessTurnRequest r) {
        PageDoc p = targets.page(userId, r);
        if (!outlineWanted(p.getWriting())) throw PageTargets.noPlan();
        return new Target("PAGE", p.getId(), null, PageTargets.lock(p.getId()));
    }

    @Override
    public ObjectNode taskInput(HarnessTurn t) {
        return targets.taskInput(t);
    }

    @Override
    public Object apply(HarnessTurn t, JsonNode r) {
        PageDoc p = pages.findForUpdate(t.getTargetId()).orElseThrow(() -> new Discard("page deleted"));
        if (!outlineWanted(p.getWriting())) throw new Discard("writing changed");
        JsonNode data = r.path("data");
        ObjectNode writing = (ObjectNode) p.getWriting().deepCopy();
        String title = data.path("title").asString("").strip();
        if (title.isEmpty()) writing.putNull("title");
        else writing.put("title", PageTargets.cut(title, 200));
        ArrayNode items = writing.putArray("items");
        int n = 0;
        for (JsonNode s : data.path("sections")) {
            ObjectNode item = items.addObject().put("id", "s" + (++n))
                    .put("title", s.path("title").asString("")).put("brief", s.path("brief").asString(""));
            item.set("points", s.path("points").isArray() ? s.get("points").deepCopy() : json.createArrayNode());
            item.put("status", "EMPTY").putNull("gist");
        }
        p.setWriting(writing);
        pages.save(p);
        return new Data(p.getId(), writing);
    }

    /** A multi-section plan without any written section yet. */
    static boolean outlineWanted(JsonNode writing) {
        if (writing == null || !writing.isObject() || writing.path("plan").path("single").asBoolean(false)) return false;
        for (JsonNode i : writing.path("items")) if ("READY".equals(i.path("status").asString(""))) return false;
        return writing.path("plan").isObject();
    }
}
