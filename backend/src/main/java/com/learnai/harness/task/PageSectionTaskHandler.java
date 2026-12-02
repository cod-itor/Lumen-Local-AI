package com.learnai.harness.task;

import com.learnai.dto.request.HarnessTurnRequest;
import com.learnai.dto.response.PageDtos.PageProposalDto;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.PageDoc;
import com.learnai.entity.PageProposal;
import com.learnai.entity.enums.ProposalJoin;
import com.learnai.entity.enums.ProposalKind;
import com.learnai.entity.enums.Task;
import com.learnai.entity.enums.TurnStatus;
import com.learnai.repository.PageDocRepository;
import com.learnai.repository.PageProposalRepository;
import com.learnai.service.impl.PageServiceImpl;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

import java.util.Set;
import java.util.UUID;

/**
 * PAGE_SECTION (API_CONTRACT §6.13): one section as a proposal. With `sectionId` the proposal is auto-accepted and
 * that outline item becomes READY; a turn that ends FAILED or BLOCKED marks the item FAILED.
 */
@Component
@RequiredArgsConstructor
public class PageSectionTaskHandler implements TaskHandler {

    public record Data(UUID pageId, PageProposalDto proposal, boolean unchanged, JsonNode writing) {}

    static final Set<String> WRITABLE = Set.of("EMPTY", "FAILED");

    private final PageTargets targets;
    private final PageDocRepository pages;
    private final PageProposalRepository proposals;
    private final ObjectMapper json;

    @Override
    public Task task() {
        return Task.PAGE_SECTION;
    }

    @Override
    public Target target(UUID userId, HarnessTurnRequest r) {
        PageDoc p = targets.page(userId, r);
        JsonNode in = targets.input(r);
        UUID groupId = PageTargets.uuid(in, "groupId", true);
        PageTargets.text(in, "before", 0, 2000, false);
        String sectionId = PageTargets.text(in, "sectionId", 1, 8, false);
        if (sectionId != null) {
            ObjectNode item = PageTargets.item(p.getWriting(), sectionId);
            if (item == null) throw PageTargets.noPlan();
            String status = item.path("status").asString("");
            if (!WRITABLE.contains(status)) throw PageTargets.itemState(status);
        } else {
            JsonNode section = in.path("section");
            if (!section.isObject()) {
                throw com.learnai.exception.ApiException.validation("taskInput.section",
                        "Send sectionId, or section with anchor.");
            }
            PageTargets.text(section, "title", 1, 120, false);
            PageTargets.text(section, "about", 1, 500, true);
            PageTargets.cursorOrEnd(in.path("anchor"));
        }
        targets.ownMessage(userId, PageTargets.uuid(in, "messageId", false));
        targets.checkReview(p.getId(), groupId);
        return new Target("PAGE", p.getId(), null, PageTargets.lock(p.getId()));
    }

    @Override
    public ObjectNode taskInput(HarnessTurn t) {
        return targets.taskInput(t);
    }

    @Override
    public Object apply(HarnessTurn t, JsonNode r) {
        PageDoc p = pages.findForUpdate(t.getTargetId()).orElseThrow(() -> new Discard("page deleted"));
        JsonNode in = targets.storedInput(t);
        UUID groupId = PageTargets.uuid(in, "groupId", true);
        if (!targets.reviewFree(p.getId(), groupId)) throw new Discard("another group is waiting for review");
        String sectionId = in.path("sectionId").asString(null);
        ObjectNode writing = p.getWriting() == null || !p.getWriting().isObject() ? null
                : (ObjectNode) p.getWriting().deepCopy();
        ObjectNode item = null;
        if (sectionId != null) {
            item = PageTargets.item(writing, sectionId);
            if (item == null || !WRITABLE.contains(item.path("status").asString(""))) {
                throw new Discard("outline item changed");
            }
        }
        JsonNode f = r.path("data");
        if (f.path("unchanged").asBoolean(false)) return new Data(p.getId(), null, true, writing);

        String title = f.path("title").asString(null);
        PageProposal x = PageProposal.builder().pageId(p.getId()).userId(p.getUserId()).turnId(t.getId())
                .groupId(groupId).messageId(PageTargets.uuid(in, "messageId", false)).kind(ProposalKind.SECTION)
                .anchor(sectionId != null ? json.createObjectNode().put("kind", "END") : in.path("anchor").deepCopy())
                .sectionId(sectionId).text(f.path("text").asString(""))
                .title(title == null || title.isBlank() ? null : PageTargets.cut(title, 200))
                .joinMode("INLINE".equals(f.path("join").asString("")) ? ProposalJoin.INLINE : ProposalJoin.BLOCK)
                .autoAccept(sectionId != null)
                .warnings(f.path("warnings").isArray() ? f.get("warnings").deepCopy() : json.createArrayNode())
                .model(t.getModel() == null ? null : PageTargets.cut(t.getModel(), 100))
                .build();
        x = proposals.saveAndFlush(x);
        if (item != null) {
            item.put("status", "READY");
            JsonNode gist = f.path("gist");
            if (gist.isString()) item.put("gist", gist.asString());
            else item.putNull("gist");
            p.setWriting(writing);
            pages.save(p);
        }
        return new Data(p.getId(), PageServiceImpl.proposal(x), false, writing);
    }

    @Override
    public void onTerminal(HarnessTurn t, TurnStatus status) {
        if (status != TurnStatus.FAILED && status != TurnStatus.BLOCKED) return;
        String sectionId = targets.storedInput(t).path("sectionId").asString(null);
        if (sectionId == null) return;
        pages.findForUpdate(t.getTargetId()).ifPresent(p -> {
            if (p.getWriting() == null || !p.getWriting().isObject()) return;
            ObjectNode writing = (ObjectNode) p.getWriting().deepCopy();
            ObjectNode item = PageTargets.item(writing, sectionId);
            if (item == null || !"EMPTY".equals(item.path("status").asString(""))) return;
            item.put("status", "FAILED");
            p.setWriting(writing);
            pages.save(p);
        });
    }
}
