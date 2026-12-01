package com.learnai.jobs;

import com.learnai.client.AiFeatures;
import com.learnai.dto.response.JobDto;
import com.learnai.entity.Job;
import com.learnai.entity.enums.JobStatus;
import com.learnai.entity.enums.JobType;
import com.learnai.exception.ApiException;
import com.learnai.harness.SseWriter;
import com.learnai.repository.DocumentRepository;
import com.learnai.repository.JobRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ScheduledExecutorService;

/** Job reads, event streams and cancel (API_CONTRACT §5.2, §6.6). */
@Service
@RequiredArgsConstructor
public class JobService {

    public static final String UPLOAD_CANCELLED = "Upload cancelled.";

    private final JobRepository jobs;
    private final DocumentRepository documents;
    private final JobEventBus bus;
    private final ObjectMapper json;
    private final ScheduledExecutorService sseHeartbeat;
    private final TransactionTemplate tx;
    /** Running jobs asked to stop; the handler checks this and disposes the AI stream. */
    final Set<UUID> cancelRequested = ConcurrentHashMap.newKeySet();

    public Job own(UUID userId, UUID id) {
        return jobs.findByIdAndUserId(id, userId).orElseThrow(() -> ApiException.notFound("job"));
    }

    public JobDto get(UUID userId, UUID id) {
        return toDto(own(userId, id));
    }

    public SseEmitter events(UUID userId, UUID id) {
        own(userId, id);
        SseEmitter emitter = new SseEmitter(0L);
        SseWriter w = new SseWriter(emitter, json, sseHeartbeat);
        Runnable unsubscribe = bus.subscribe(id, (event, data) -> {
            if ("progress".equals(event)) w.send(event, data);
            else w.finish(event, data);
        });
        w.onDisconnect(unsubscribe);
        // Subscribe first, then read: a job that finished in between still reaches the client.
        Job j = jobs.findById(id).orElseThrow();
        if (j.getStatus().isTerminal()) {
            unsubscribe.run();
            terminal(j, w);
        }
        return emitter;
    }

    void terminal(Job j, SseWriter w) {
        if (j.getStatus() == JobStatus.SUCCEEDED) {
            w.finish("done", toDto(j));
        } else {
            boolean cancelled = j.getStatus() == JobStatus.CANCELLED;
            w.finish("error", errorEvent(cancelled ? "CANCELLED" : errorCode(j), j.getError(),
                    cancelled ? null : storedDetails(j)));
        }
    }

    private static String errorCode(Job j) {
        String code = stored(j, "errorCode");
        return code == null ? "INTERNAL_ERROR" : code;
    }

    /** `{feature, reason?}` kept in a failed job's result, or null (a job stored before reasons has none). */
    private static Map<String, Object> storedDetails(Job j) {
        String feature = stored(j, "feature");
        if (feature == null) return null;
        String reason = stored(j, "reason");
        return reason == null ? Map.of("feature", feature) : Map.of("feature", feature, "reason", reason);
    }

    private static String stored(Job j, String key) {
        return j.getResult() != null && j.getResult().path(key).isString() ? j.getResult().path(key).asString() : null;
    }

    /**
     * `result` of a failed job: `{ errorCode, feature?, reason? }` (`details` of a FEATURE_UNAVAILABLE refusal).
     */
    ObjectNode errorResult(String code, Map<String, Object> details) {
        ObjectNode r = json.createObjectNode().put("errorCode", code);
        if (details != null && details.get("feature") instanceof String f) {
            r.put("feature", f);
            if (details.get("reason") instanceof String reason) r.put("reason", reason);
        }
        return r;
    }

    /**
     * The job `error` event. A refusal keeps `details` (`{feature, reason}`) so the client can pick its own EN/KM
     * text; a feature that is installed but not running works again once it runs, so that one is retryable.
     */
    static Map<String, Object> errorEvent(String code, String message, Map<String, Object> details) {
        Map<String, Object> e = new LinkedHashMap<>();
        e.put("code", code == null ? "INTERNAL_ERROR" : code);
        e.put("message", message == null ? "The job failed." : message);
        boolean notRunning = details != null && AiFeatures.NOT_RUNNING.equals(details.get("reason"));
        e.put("retryable", "AI_SERVICE_UNAVAILABLE".equals(code) || "AI_TIMEOUT".equals(code) || notRunning);
        if (details != null && details.get("feature") instanceof String) e.put("details", details);
        return e;
    }

    public JobDto cancel(UUID userId, UUID id) {
        Job j = own(userId, id);
        if (j.getStatus().isTerminal()) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This job already finished.");
        }
        if (j.getStatus() == JobStatus.QUEUED) {
            // QUEUED only: if the runner claimed the job between our read and this update, fall through and ask the
            // running handler to stop (before, the row said CANCELLED while the ingest ran on and set READY).
            int n = tx.execute(s -> jobs.cancelQueued(id, UPLOAD_CANCELLED));
            if (n > 0) {
                failDocument(j, UPLOAD_CANCELLED);
                Job done = jobs.findById(id).orElseThrow();
                bus.publish(id, "error", Map.of("code", "CANCELLED", "message", UPLOAD_CANCELLED, "retryable", false));
                return toDto(done);
            }
        }
        cancelRequested.add(id);
        return toDto(jobs.findById(id).orElseThrow());
    }

    void failDocument(Job j, String error) {
        if (j.getType() != JobType.INGEST) return;
        String doc = j.getPayload().path("documentId").asString(null);
        if (doc != null) tx.executeWithoutResult(s -> documents.failIfOpen(UUID.fromString(doc), error));
    }

    public JobDto toDto(Job j) {
        return new JobDto(j.getId(), j.getType(), j.getStatus(), j.getProgress(), j.getStage(), j.getResult(),
                j.getError(), j.getCreatedAt(), j.getUpdatedAt());
    }
}
