package com.learnai.harness.task;

import com.learnai.dto.request.HarnessTurnRequest;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.PageDoc;
import com.learnai.entity.enums.ProposalKind;
import com.learnai.entity.enums.Task;
import com.learnai.exception.ApiException;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

import java.util.Set;
import java.util.UUID;

/** PAGE_EDIT (API_CONTRACT §6.13): a revision of selected text as a proposal the person accepts or rejects. */
@Component
@RequiredArgsConstructor
public class PageEditTaskHandler implements TaskHandler {

    static final Set<String> OPS = Set.of("IMPROVE", "SHORTEN", "EXPAND", "GRAMMAR", "TONE", "CUSTOM");
    static final Set<String> TONES = Set.of("FORMAL", "FRIENDLY", "SIMPLE", "ACADEMIC");

    private final PageTargets targets;

    @Override
    public Task task() {
        return Task.PAGE_EDIT;
    }

    @Override
    public Target target(UUID userId, HarnessTurnRequest r) {
        PageDoc p = targets.page(userId, r);
        JsonNode in = targets.input(r);
        String op = PageTargets.oneOf(in, "op", OPS, true);
        PageTargets.oneOf(in, "tone", TONES, "TONE".equals(op));
        PageTargets.text(in, "instruction", 1, 500, "CUSTOM".equals(op));
        PageTargets.text(in, "text", 1, 6000, true);
        PageTargets.text(in, "before", 0, 400, false);
        PageTargets.text(in, "after", 0, 300, false);
        PageTargets.text(in, "sectionHeading", 0, 200, false);
        if (!in.path("anchor").isObject()) throw ApiException.validation("taskInput.anchor", "anchor is required.");
        PageTargets.range(in.path("anchor"));
        PageTargets.part(in.path("part"));
        UUID groupId = PageTargets.uuid(in, "groupId", true);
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
        return targets.propose(t, r, ProposalKind.EDIT);
    }
}
