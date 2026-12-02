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

import java.util.UUID;

/** PAGE_CONTINUE (API_CONTRACT §6.13): more text at the cursor or the end, as a proposal. */
@Component
@RequiredArgsConstructor
public class PageContinueTaskHandler implements TaskHandler {

    private final PageTargets targets;

    @Override
    public Task task() {
        return Task.PAGE_CONTINUE;
    }

    @Override
    public Target target(UUID userId, HarnessTurnRequest r) {
        PageDoc p = targets.page(userId, r);
        JsonNode in = targets.input(r);
        PageTargets.text(in, "before", 1, 2000, true);
        PageTargets.text(in, "nextHeading", 0, 200, false);
        PageTargets.text(in, "sectionHeading", 0, 200, false);
        if (!in.path("anchor").isObject()) throw ApiException.validation("taskInput.anchor", "anchor is required.");
        PageTargets.cursorOrEnd(in.path("anchor"));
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
        return targets.propose(t, r, ProposalKind.CONTINUE);
    }
}
