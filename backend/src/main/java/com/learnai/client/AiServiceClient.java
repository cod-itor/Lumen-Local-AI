package com.learnai.client;

import com.learnai.config.AppProperties;
import io.netty.channel.ChannelOption;
import lombok.extern.slf4j.Slf4j;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.client.reactive.ReactorClientHttpConnector;
import org.springframework.http.codec.ServerSentEvent;
import org.springframework.stereotype.Component;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.reactive.function.client.WebClientRequestException;
import org.springframework.web.reactive.function.client.WebClientResponseException;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;
import reactor.netty.http.client.HttpClient;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.TimeoutException;

/** All calls to the AI service (BACKEND.md §8). Bodies are sent and parsed as JSON text. */
@Slf4j
@Component
public class AiServiceClient {

    /** NLLB on the CPU: a long text takes many seconds (s3 plan check: at least 120 s). */
    static final Duration TRANSLATE_TIMEOUT = Duration.ofSeconds(120);
    private static final ParameterizedTypeReference<ServerSentEvent<String>> SSE =
            new ParameterizedTypeReference<>() {};

    private final WebClient web;
    private final ObjectMapper json;
    private final AppProperties.AiService cfg;
    private volatile JsonNode capabilities;
    private volatile Instant capabilitiesAt = Instant.EPOCH;

    public AiServiceClient(AppProperties props, ObjectMapper json) {
        this.cfg = props.aiService();
        this.json = json;
        HttpClient http = HttpClient.create()
                .option(ChannelOption.CONNECT_TIMEOUT_MILLIS, cfg.connectTimeoutMs() > 0 ? cfg.connectTimeoutMs() : 5000);
        this.web = WebClient.builder().baseUrl(cfg.url())
                .defaultHeader("X-Internal-Token", cfg.token() == null ? "" : cfg.token())
                .clientConnector(new ReactorClientHttpConnector(http))
                .codecs(c -> c.defaultCodecs().maxInMemorySize(4 * 1024 * 1024))
                .build();
    }

    // ------------------------------------------------------------------ JSON calls

    /** Cached for 10 s (BACKEND.md §9.5). */
    public JsonNode capabilities() {
        if (capabilities != null && capabilitiesAt.isAfter(Instant.now().minusSeconds(10))) return capabilities;
        JsonNode c = getJson("/capabilities", Duration.ofSeconds(5));
        capabilities = c;
        capabilitiesAt = Instant.now();
        return c;
    }

    /** POST /voice/tts → WAV bytes (only called when features.tts is on). */
    public byte[] tts(String text, String lang) {
        ObjectNode body = json.createObjectNode().put("text", text).put("lang", lang);
        return web.post().uri("/voice/tts").contentType(MediaType.APPLICATION_JSON)
                .bodyValue(json.writeValueAsString(body))
                .retrieve().bodyToMono(byte[].class)
                .timeout(Duration.ofSeconds(60)).onErrorMap(this::map).block();
    }

    /** AI service /status (loaded models, queue). */
    public JsonNode status() {
        return getJson("/status", Duration.ofSeconds(4));
    }

    public JsonNode profile(String kind, String model, JsonNode overrides) {
        ObjectNode body = json.createObjectNode().put("kind", kind).put("model", model);
        body.set("overrides", overrides == null ? json.createObjectNode() : overrides);
        return postJson("/models/profile", body, Duration.ofSeconds(5));
    }

    public JsonNode suites() {
        return getJson("/evals/suites", Duration.ofSeconds(10));
    }

    public JsonNode suite(String id) {
        return getJson("/evals/suites/" + id, Duration.ofSeconds(10));
    }

    /** POST /guard/check: input guardrails for non-chat text (learning goal, image prompt). */
    public JsonNode guardCheck(String text, String kind, String profile) {
        ObjectNode body = json.createObjectNode().put("text", text).put("kind", kind).put("profile", profile);
        return postJson("/guard/check", body, Duration.ofSeconds(15));
    }

    /** Pages: the writing plan of a brief, with the input guard's verdict (API_CONTRACT §6.13 internal). */
    public JsonNode pagesPlan(JsonNode req) {
        return postJson("/pages/plan", req, Duration.ofSeconds(cfg.prepareTimeoutS()));
    }

    /** Pages: what the model may write in one turn; {@code available} false when it cannot write pages. */
    public JsonNode pagesLimits(JsonNode req) {
        return postJson("/pages/limits", req, Duration.ofSeconds(5));
    }

    /**
     * Pages: a .docx upload as Markdown, {@code {markdown, lost}}; {@code path} is relative to STORAGE_DIR. Errors
     * DOCX_UNREADABLE and DOCX_TOO_LARGE keep their code (the caller answers 415 / 413).
     */
    public JsonNode docxImport(String path) {
        return postJson("/pages/docx-import", json.createObjectNode().put("path", path), Duration.ofSeconds(60));
    }

    /** Pages: a page as a Word file; {@code sources} is {@code [{n, title, url}]}. */
    public byte[] docxExport(String title, String markdown, JsonNode sources) {
        ObjectNode body = json.createObjectNode().put("title", title).put("markdown", markdown);
        body.set("sources", sources);
        return web.post().uri("/pages/docx-export").contentType(MediaType.APPLICATION_JSON)
                .bodyValue(json.writeValueAsString(body))
                .retrieve().bodyToMono(byte[].class)
                .timeout(Duration.ofSeconds(60)).onErrorMap(this::map).block();
    }

    /**
     * POST /translate: Markdown-safe EN ↔ KM machine translation (NLLB, CPU: up to 6000 characters can take long),
     * {@code {text}}. A translator that is installed but failed to load (MODEL_UNAVAILABLE) is reported as the
     * feature not running: 503 FEATURE_UNAVAILABLE {feature:'translation', reason:'notRunning'}, retryable.
     */
    public JsonNode translate(String text, String source, String target) {
        ObjectNode body = json.createObjectNode().put("text", text).put("source", source).put("target", target);
        try {
            return postJson("/translate", body, TRANSLATE_TIMEOUT);
        } catch (AiServiceException e) {
            if (!"MODEL_UNAVAILABLE".equals(e.getCode())) throw e;
            throw new AiServiceException(HttpStatus.SERVICE_UNAVAILABLE, "FEATURE_UNAVAILABLE", e.getMessage(), true,
                    AiFeatures.details("translation", AiFeatures.NOT_RUNNING));
        }
    }

    /** GET /rules/catalog: every harness rule with its group, EN/KM title and description, and whether it is locked. */
    public JsonNode rulesCatalog() {
        return getJson("/rules/catalog", Duration.ofSeconds(5));
    }

    public JsonNode catalog() {
        return getJson("/models/catalog", Duration.ofSeconds(5));
    }

    public JsonNode finalizeTurn(JsonNode req) {
        return postJson("/harness/finalize", req, Duration.ofSeconds(cfg.finalizeTimeoutS()));
    }

    // ------------------------------------------------------------------ streams

    public Flux<AiEvent> prepare(JsonNode req) {
        return stream("/harness/prepare", req, Duration.ofSeconds(cfg.prepareTimeoutS()));
    }

    /** POST /rag/ingest (AI_SERVICE.md §13): progress / done / error events. */
    public Flux<AiEvent> ingest(JsonNode req) {
        return stream("/rag/ingest", req, Duration.ofSeconds(cfg.jobTimeoutS()));
    }

    /** POST /images/generate or /images/variations (AI_SERVICE.md §10.1): progress / done / error. */
    public Flux<AiEvent> images(boolean variations, JsonNode req) {
        return stream(variations ? "/images/variations" : "/images/generate", req, Duration.ofSeconds(cfg.jobTimeoutS()));
    }

    public JsonNode removeBackground(String inputPath, String outputPath) {
        ObjectNode body = json.createObjectNode().put("inputPath", inputPath).put("outputPath", outputPath);
        return postJson("/images/remove-background", body, Duration.ofSeconds(180));
    }

    public void deleteDocumentChunks(java.util.UUID documentId) {
        web.delete().uri("/rag/documents/{id}", documentId).retrieve().toBodilessEntity()
                .timeout(Duration.ofSeconds(30)).onErrorMap(this::map).block();
    }

    public Flux<AiEvent> generate(JsonNode req) {
        return stream("/generate", req, Duration.ofSeconds(cfg.generateIdleTimeoutS()));
    }

    private Flux<AiEvent> stream(String path, JsonNode body, Duration idle) {
        return web.post().uri(path)
                .contentType(MediaType.APPLICATION_JSON)
                .accept(MediaType.TEXT_EVENT_STREAM)
                .bodyValue(json.writeValueAsString(body))
                .retrieve()
                .bodyToFlux(SSE)
                // The idle timer runs on the raw stream, so the AI service's 15 s keep-alive comments count as
                // "alive". Before, they were filtered out first and a healthy turn that needed more than the idle
                // time before its first token (cold model load, a long prompt, a second request waiting inside
                // Ollama) failed with AI_TIMEOUT. A hung model is ended by the AI service's own Ollama timeout.
                .timeout(idle)
                .filter(e -> e.event() != null && e.data() != null)
                .map(e -> new AiEvent(e.event(), json.readTree(e.data())))
                .onErrorMap(this::map);
    }

    private JsonNode getJson(String path, Duration timeout) {
        return web.get().uri(path).retrieve().bodyToMono(String.class)
                .timeout(timeout).onErrorMap(this::map)
                .map(json::readTree).block();
    }

    private JsonNode postJson(String path, JsonNode body, Duration timeout) {
        return web.post().uri(path).contentType(MediaType.APPLICATION_JSON)
                .bodyValue(json.writeValueAsString(body))
                .retrieve().bodyToMono(String.class)
                .timeout(timeout).onErrorMap(this::map)
                .map(json::readTree).block();
    }

    Throwable map(Throwable t) {
        if (t instanceof AiServiceException) return t;
        if (t instanceof TimeoutException) return AiServiceException.timeout();
        if (t instanceof WebClientRequestException) {
            return t.getCause() instanceof TimeoutException ? AiServiceException.timeout()
                    : AiServiceException.unavailable();
        }
        if (t instanceof WebClientResponseException r) {
            String code = "AI_SERVICE_UNAVAILABLE";
            String message = "The AI service failed.";
            java.util.Map<String, Object> details = null;
            boolean retryable = r.getStatusCode().is5xxServerError();
            try {
                JsonNode b = json.readTree(r.getResponseBodyAsString());
                if (b.hasNonNull("code")) code = b.get("code").asString();
                if (b.hasNonNull("message")) message = b.get("message").asString();
                // The AI service says itself whether trying again can help (a feature not running: yes; not
                // installed: no); a body without it keeps the status rule.
                if (b.path("retryable").isBoolean()) retryable = b.get("retryable").asBoolean();
                details = AiServiceException.details(b);
            } catch (RuntimeException ignored) {
                // not a JSON error body
            }
            log.warn("AI service {} {}: {}", r.getStatusCode().value(), code, message);
            HttpStatus status = switch (code) {
                case "FEATURE_UNAVAILABLE", "PROVIDER_UNAVAILABLE", "NOT_IMPLEMENTED" -> HttpStatus.SERVICE_UNAVAILABLE;
                case "CONTEXT_TOO_SMALL", "RULES_INVALID" -> HttpStatus.UNPROCESSABLE_CONTENT;
                default -> r.getStatusCode().is4xxClientError() ? HttpStatus.BAD_GATEWAY : HttpStatus.SERVICE_UNAVAILABLE;
            };
            return new AiServiceException(status, code, message, retryable, details);
        }
        log.warn("AI service call failed", t);
        return AiServiceException.unavailable();
    }
}
