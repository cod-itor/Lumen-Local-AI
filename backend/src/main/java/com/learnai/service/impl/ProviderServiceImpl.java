package com.learnai.service.impl;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.client.AiServiceException;
import com.learnai.client.AiEvent;
import com.learnai.dto.request.CreateProviderRequest;
import com.learnai.dto.request.ProviderTestResultRequest;
import com.learnai.dto.request.UpdateProviderRequest;
import com.learnai.dto.response.ProviderDto;
import com.learnai.entity.enums.ProviderStatus;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.node.ObjectNode;
import java.time.Duration;
import java.util.regex.Pattern;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.enums.ProviderKind;
import com.learnai.entity.enums.ProviderKindSide;
import com.learnai.exception.ApiException;
import com.learnai.repository.ModelProviderRepository;
import com.learnai.service.ProviderService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.time.Instant;
import java.util.List;
import java.util.Objects;
import java.util.UUID;

import static com.learnai.client.AiFeatures.Feature.HOST_CHAT;

@Slf4j
@Service
@RequiredArgsConstructor
public class ProviderServiceImpl implements ProviderService {

    private final ModelProviderRepository providers;
    private final AiServiceClient ai;
    private final AiFeatures features;
    private final ObjectMapper json;
    private final TransactionTemplate tx;
    private volatile JsonNode catalogCache;
    private volatile Instant catalogAt = Instant.EPOCH;

    /**
     * Keeps the automatic HOST row in line with what the AI service reports: `setup.sh` can leave the built-in model
     * out or pick another one. Host chat off → the row stays (old turns and Model Test runs point at it) but it is
     * not the default; host chat on → the row follows the current host model.
     */
    @Override
    public List<ProviderDto> list(UUID userId) {
        JsonNode caps = features.capabilitiesOrNull();
        boolean hostUsable = caps == null || AiFeatures.on(caps, HOST_CHAT); // AI service down: rows stay as they are
        if (caps != null) {
            ensureHost(userId, caps);
            if (hostUsable) {
                providers.findByUserIdAndKind(userId, ProviderKind.HOST).ifPresent(h -> followHostModel(h, caps));
            }
        }
        tx.executeWithoutResult(s -> fixDefault(userId, hostUsable));
        return providers.findByUserIdOrderByCreatedAtAsc(userId).stream().map(p -> toDto(p, caps)).toList();
    }

    /**
     * No default → the first row that can answer becomes it; a HOST row that cannot answer (host chat off) gives it
     * to the first other row. Host chat coming back does not move the default back to HOST.
     */
    private void fixDefault(UUID userId, boolean hostUsable) {
        providers.lockUser(userId);
        List<ModelProvider> all = providers.findByUserIdOrderByCreatedAtAsc(userId);
        ModelProvider current = all.stream().filter(ModelProvider::isDefaultProvider).findFirst().orElse(null);
        if (current != null && (hostUsable || current.getKind() != ProviderKind.HOST)) return;
        if (current != null) {
            providers.clearDefault(userId);
            all = providers.findByUserIdOrderByCreatedAtAsc(userId);
        }
        all.stream().filter(p -> hostUsable || p.getKind() != ProviderKind.HOST).findFirst()
                .ifPresent(p -> p.setDefaultProvider(true));
    }

    /**
     * The HOST row with the model the AI service serves now. The profile is fetched before the transaction; the row
     * is then read again under its lock and only the model, profile and status change, so a rename or a default
     * change made meanwhile is kept. The change commits on its own: a caller's transaction (Model Test start) would
     * otherwise keep the row locked through its own AI calls.
     */
    private ModelProvider followHostModel(ModelProvider host, JsonNode caps) {
        String model = hostModelName(caps);
        if (model == null || servesHostModel(caps, host.getModel())) return host;
        ObjectNode none = json.createObjectNode();
        JsonNode profile;
        try {
            profile = ai.profile(ProviderKind.HOST.name(), model, none);
        } catch (AiServiceException e) {
            return host; // tried again on the next read
        }
        ModelProvider saved = ownTx().execute(s -> {
            ModelProvider fresh = providers.findForUpdate(host.getId()).orElse(null);
            if (fresh == null || servesHostModel(caps, fresh.getModel())) return fresh;
            log.info("Host provider {} follows the host model {} → {}", fresh.getId(), fresh.getModel(), model);
            fresh.setModel(model);
            fresh.setProfileOverrides(none);
            fresh.setModelProfile(profile);
            fresh.setProfileRulesVersion(caps.path("rulesVersion").asString(null));
            fresh.setStatus(ProviderStatus.UNTESTED);
            fresh.setLastTestMessage(null);
            fresh.setLastTestedAt(null);
            return fresh;
        });
        return saved == null ? host : saved;
    }

    /** A transaction of its own, also when the caller has one (REQUIRES_NEW). */
    private TransactionTemplate ownTx() {
        TransactionTemplate t = new TransactionTemplate(tx.getTransactionManager());
        t.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        return t;
    }

    /** The AI service's default chat model when it serves it, else the first one it serves; null when none. */
    static String hostModelName(JsonNode caps) {
        JsonNode models = caps.path("hostChatModels");
        if (models.isEmpty()) return null;
        String preferred = caps.path("defaultChatModel").asString(null);
        return servesHostModel(caps, preferred) ? preferred : models.get(0).asString();
    }

    private static boolean servesHostModel(JsonNode caps, String model) {
        for (JsonNode m : caps.path("hostChatModels")) {
            if (m.asString().equals(model)) return true;
        }
        return false;
    }

    @Override
    public ModelProvider forTurn(UUID userId, UUID providerId) {
        ModelProvider p = own(userId, providerId);
        if (p.getKind() != ProviderKind.HOST) return p;
        JsonNode caps = features.capabilitiesOrNull();
        if (caps == null) return p; // the turn reports AI_SERVICE_UNAVAILABLE as before
        if (!AiFeatures.on(caps, HOST_CHAT)) throw AiFeatures.unavailable(HOST_CHAT, caps);
        return followHostModel(p, caps);
    }

    private void ensureHost(UUID userId, JsonNode caps) {
        if (providers.findByUserIdAndKind(userId, ProviderKind.HOST).isPresent()) return;
        String model = hostModelName(caps);
        if (!AiFeatures.on(caps, HOST_CHAT) || model == null) return;
        JsonNode profile;
        try {
            profile = ai.profile("HOST", model, null);
        } catch (AiServiceException e) {
            return; // the list still loads; the row is created on a later read
        }
        try {
            tx.executeWithoutResult(s -> {
                providers.lockUser(userId);
                List<ModelProvider> all = providers.findByUserIdOrderByCreatedAtAsc(userId);
                if (all.stream().anyMatch(p -> p.getKind() == ProviderKind.HOST)) return;
                providers.saveAndFlush(ModelProvider.builder()
                        .userId(userId).name("Host model").kind(ProviderKind.HOST).model(model)
                        .modelProfile(profile).profileOverrides(json.createObjectNode())
                        .profileRulesVersion(caps.path("rulesVersion").asString(null))
                        .defaultProvider(all.stream().noneMatch(ModelProvider::isDefaultProvider))
                        .build());
            });
        } catch (DataIntegrityViolationException e) {
            // Every writer of these rows takes the user lock first, so this means a writer that does not: the list
            // still loads, with the rows as they are.
            log.warn("Host provider for {} not created: {}", userId, e.getMostSpecificCause().getMessage());
        }
    }

    @Override
    public JsonNode catalog() {
        if (catalogCache == null || catalogAt.isBefore(Instant.now().minusSeconds(600))) {
            catalogCache = ai.catalog();
            catalogAt = Instant.now();
        }
        return catalogCache;
    }

    /**
     * A HOST row while host chat is off → 503 FEATURE_UNAVAILABLE. Joins the caller's transaction (PATCH /settings),
     * which keeps the lock until it commits, so `/capabilities` (up to 5 s) is read before the lock is taken.
     */
    @Override
    public ProviderDto setDefault(UUID userId, UUID providerId) {
        ModelProvider p = own(userId, providerId);
        JsonNode caps = features.capabilitiesOrNull();
        if (p.getKind() == ProviderKind.HOST && caps != null && !AiFeatures.on(caps, HOST_CHAT)) {
            throw AiFeatures.unavailable(HOST_CHAT, caps);
        }
        ModelProvider saved = tx.execute(s -> {
            providers.lockUser(userId);
            providers.clearDefault(userId);
            ModelProvider fresh = providers.findById(p.getId()).orElseThrow(() -> ApiException.notFound("provider"));
            fresh.setDefaultProvider(true);
            return providers.saveAndFlush(fresh);
        });
        return toDto(saved, caps);
    }

    private static final Pattern OLLAMA_URL = Pattern.compile("^http://(localhost|127\\.0\\.0\\.1)(:\\d{2,5})?$");
    private static final Pattern OLLAMA_TAG = Pattern.compile("^[a-zA-Z0-9._:/-]{1,100}$");
    private static final String DEFAULT_OLLAMA_URL = "http://localhost:11434";

    @Override
    public ProviderDto create(UUID userId, CreateProviderRequest r) {
        String baseUrl = null;
        String model = r.model().trim();
        switch (r.kind()) {
            case HOST -> throw ApiException.validation("kind", "The host model is added automatically.");
            case REMOTE_URL -> throw remoteDisabled();
            case BROWSER -> {
                if (r.baseUrl() != null) throw ApiException.validation("baseUrl", "baseUrl must be empty for a browser model");
                model = browserEntryId(model);
            }
            case LOCAL_OLLAMA -> {
                baseUrl = ollamaUrl(r.baseUrl());
                checkTag(model);
            }
        }
        JsonNode overrides = json.createObjectNode();
        JsonNode profile = ai.profile(r.kind().name(), model, overrides);
        String rulesVersion = rulesVersion();
        String finalModel = model;
        String finalBaseUrl = baseUrl;
        JsonNode caps = features.capabilitiesOrNull();
        boolean hostOff = caps != null && !AiFeatures.on(caps, HOST_CHAT);
        ModelProvider saved = tx.execute(s -> {
            // Decided after the user lock, from the rows committed by then: an automatic HOST row created at the
            // same moment is either seen here or created after this row (and then not as the default).
            // The default when asked, or when the user has no default that can answer (a HOST row while host chat
            // is off is not one, even before a list has moved the default away from it).
            providers.lockUser(userId);
            boolean hasDefault = providers.findByUserIdOrderByCreatedAtAsc(userId).stream()
                    .anyMatch(p -> p.isDefaultProvider() && !(hostOff && p.getKind() == ProviderKind.HOST));
            boolean makeDefault = !hasDefault || Boolean.TRUE.equals(r.makeDefault());
            if (makeDefault) providers.clearDefault(userId);
            return providers.saveAndFlush(ModelProvider.builder()
                    .userId(userId).name(r.name().trim()).kind(r.kind()).baseUrl(finalBaseUrl).model(finalModel)
                    .modelProfile(profile).profileOverrides(overrides).profileRulesVersion(rulesVersion)
                    .defaultProvider(makeDefault).build());
        });
        return toDto(saved, caps);
    }

    /**
     * The checks and the profile call run first; the row is then read again under its lock and only the fields the
     * request names change, so a default change or a HOST model sync made meanwhile is kept.
     */
    @Override
    public ProviderDto update(UUID userId, UUID providerId, UpdateProviderRequest r) {
        ModelProvider p = own(userId, providerId);
        String name = r.name() == null ? null : r.name().trim();
        String url = null;
        if (r.baseUrl() != null) {
            if (p.getKind() != ProviderKind.LOCAL_OLLAMA) {
                throw ApiException.validation("baseUrl", "Only a local Ollama connection has a base URL.");
            }
            url = ollamaUrl(r.baseUrl());
        }
        if (r.apiKey() != null) throw remoteDisabled();
        String model = null;
        JsonNode profile = null;
        String rulesVersion = null;
        ObjectNode none = json.createObjectNode();
        if (r.model() != null) {
            String m = switch (p.getKind()) {
                case BROWSER -> browserEntryId(r.model().trim());
                case LOCAL_OLLAMA -> checkTag(r.model().trim());
                case HOST -> hostModel(r.model().trim());
                case REMOTE_URL -> throw remoteDisabled();
            };
            if (!m.equals(p.getModel())) {
                model = m;
                profile = ai.profile(p.getKind().name(), m, none);
                rulesVersion = rulesVersion();
            }
        }
        String newUrl = url;
        String newModel = model;
        JsonNode newProfile = profile;
        String newRulesVersion = rulesVersion;
        return toDto(tx.execute(s -> {
            ModelProvider fresh = locked(p);
            if (name != null) fresh.setName(name);
            if (newUrl != null && !newUrl.equals(fresh.getBaseUrl())) {
                fresh.setBaseUrl(newUrl);
                fresh.setStatus(ProviderStatus.UNTESTED);
            }
            if (newModel != null && !newModel.equals(fresh.getModel())) {
                fresh.setModel(newModel);
                fresh.setProfileOverrides(none);
                fresh.setModelProfile(newProfile);
                fresh.setProfileRulesVersion(newRulesVersion);
                fresh.setStatus(ProviderStatus.UNTESTED);
                fresh.setLastTestMessage(null);
                fresh.setLastTestedAt(null);
            }
            return fresh;
        }));
    }

    @Override
    public void delete(UUID userId, UUID providerId) {
        ModelProvider p = own(userId, providerId);
        if (p.getKind() == ProviderKind.HOST) {
            throw new ApiException(HttpStatus.CONFLICT, "CANNOT_DELETE_HOST", "The host model can't be removed.");
        }
        boolean hostUsable = !features.knownOff(HOST_CHAT);
        tx.executeWithoutResult(s -> {
            providers.lockUser(userId);
            List<ModelProvider> all = providers.findByUserIdOrderByCreatedAtAsc(userId);
            ModelProvider row = all.stream().filter(x -> x.getId().equals(p.getId())).findFirst().orElse(null);
            if (row == null) return; // removed meanwhile
            providers.delete(row);
            providers.flush();
            if (row.isDefaultProvider()) {
                List<ModelProvider> rest = all.stream().filter(x -> x != row)
                        .filter(x -> hostUsable || x.getKind() != ProviderKind.HOST).toList();
                ModelProvider next = rest.stream().filter(x -> x.getKind() == ProviderKind.HOST).findFirst()
                        .orElse(rest.isEmpty() ? null : rest.getFirst());
                if (next != null) next.setDefaultProvider(true);
            }
        });
    }

    @Override
    public ProviderDto testResult(UUID userId, UUID providerId, ProviderTestResultRequest r) {
        ModelProvider p = own(userId, providerId);
        if (ProviderKindSide.of(p.getKind()) != com.learnai.entity.enums.GenerationSide.CLIENT) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This model is tested by the server.");
        }
        // A result names the model it tested (LOCAL_OLLAMA sends it); one for a model this row no longer has
        // (replaced while the browser was testing) is not recorded.
        String tested = r.modelInfo() == null || r.modelInfo().name() == null ? null : r.modelInfo().name().trim();
        if (tested != null && !tested.isEmpty() && !sameModel(p, tested)) return toDto(p);
        boolean ok = Boolean.TRUE.equals(r.ok()) && r.checks().stream().allMatch(ProviderTestResultRequest.Check::ok);
        String message = r.checks().stream().filter(c -> !c.ok()).map(ProviderTestResultRequest.Check::message)
                .filter(Objects::nonNull).findFirst().orElse(ok ? "Connection works." : "The test failed.");
        Integer ctx = r.modelInfo() == null ? null : r.modelInfo().contextLength();
        int current = p.getModelProfile().path("contextWindow").asInt(0);
        ObjectNode overrides = null;
        JsonNode profile = null;
        String rulesVersion = null;
        if (ctx != null && ctx > 0 && current > 0 && ctx < current) {
            overrides = p.getProfileOverrides() instanceof ObjectNode o
                    ? (ObjectNode) o.deepCopy() : json.createObjectNode();
            overrides.put("contextWindow", ctx);
            profile = ai.profile(p.getKind().name(), p.getModel(), overrides);
            rulesVersion = rulesVersion();
        }
        ObjectNode newOverrides = overrides;
        JsonNode newProfile = profile;
        String newRulesVersion = rulesVersion;
        return toDto(tx.execute(s -> {
            ModelProvider fresh = locked(p);
            if (!fresh.getModel().equals(p.getModel())) return fresh; // the result is for a model replaced meanwhile
            setTestResult(fresh, ok, message);
            if (newProfile != null && Objects.equals(fresh.getProfileOverrides(), p.getProfileOverrides())) {
                fresh.setProfileOverrides(newOverrides);
                fresh.setModelProfile(newProfile);
                fresh.setProfileRulesVersion(newRulesVersion);
            }
            return fresh;
        }));
    }

    /** True when `name` is the row's model; for a browser model also its catalog entry's other build (fallbackId). */
    private boolean sameModel(ModelProvider p, String name) {
        if (name.equals(p.getModel())) return true;
        if (p.getKind() != ProviderKind.BROWSER) return false;
        try {
            return browserEntryId(name).equals(p.getModel());
        } catch (ApiException e) {
            return false; // not in the catalog, or the catalog cannot be read
        }
    }

    /** The row read again under its lock, inside the caller's transaction (it cannot be another user's: same id). */
    private ModelProvider locked(ModelProvider p) {
        return providers.findForUpdate(p.getId()).orElseThrow(() -> ApiException.notFound("provider"));
    }

    private static void setTestResult(ModelProvider p, boolean ok, String message) {
        p.setStatus(ok ? ProviderStatus.OK : ProviderStatus.FAILED);
        p.setLastTestedAt(Instant.now());
        p.setLastTestMessage(message.length() > 500 ? message.substring(0, 500) : message);
    }

    @Override
    public ProviderDto test(UUID userId, UUID providerId) {
        if (own(userId, providerId).getKind() != ProviderKind.HOST) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This model is tested in your browser.");
        }
        ModelProvider p = forTurn(userId, providerId);
        ObjectNode g = json.createObjectNode().put("turnId", "provider-test-" + p.getId());
        g.putObject("target").put("kind", p.getKind().name()).put("model", p.getModel());
        g.putArray("messages").addObject().put("role", "user").put("content", "Reply with the word OK.");
        g.putObject("params").put("temperature", 0.0).put("topP", 0.9).put("maxTokens", 5)
                .put("numCtx", 2048).put("repeatPenalty", 1.0).putArray("stop");
        g.putNull("outputSchema");
        g.set("modelProfile", p.getModelProfile());
        g.putObject("clientGuard").putArray("stopPatterns");
        StringBuilder out = new StringBuilder();
        String error = null;
        try {
            for (AiEvent ev : ai.generate(g).take(Duration.ofSeconds(90)).toIterable()) {
                if ("token".equals(ev.name())) out.append(ev.data().path("text").asString(""));
                if ("error".equals(ev.name())) error = ev.data().path("message").asString("The model failed to answer.");
            }
        } catch (AiServiceException e) {
            error = e.getMessage();
        }
        boolean ok = error == null && out.toString().toLowerCase(java.util.Locale.ROOT).contains("ok");
        String msg = ok ? "Connection works." : error != null ? error : "The model didn't answer as expected.";
        // The generation above can take 90 s and holds no transaction; only the test fields are written, and only
        // when the row still has the model that was tested (a HOST sync or an edit may have replaced it).
        return toDto(tx.execute(s -> {
            ModelProvider fresh = locked(p);
            if (fresh.getModel().equals(p.getModel())) setTestResult(fresh, ok, msg);
            return fresh;
        }));
    }

    private ModelProvider own(UUID userId, UUID providerId) {
        return providers.findByIdAndUserId(providerId, userId).orElseThrow(() -> ApiException.notFound("provider"));
    }

    private static ApiException remoteDisabled() {
        return new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "FEATURE_UNAVAILABLE",
                "Remote model URLs are turned off on this server.");
    }

    private String browserEntryId(String model) {
        for (JsonNode m : catalog().path("browser").path("models")) {
            if (model.equals(m.path("id").asString()) || model.equals(m.path("fallbackId").asString())) {
                return m.path("id").asString();
            }
        }
        throw ApiException.validation("model", "model must be one of the browser models in the catalog");
    }

    private String hostModel(String model) {
        for (JsonNode m : ai.capabilities().path("hostChatModels")) {
            if (model.equals(m.asString())) return model;
        }
        throw ApiException.validation("model", "model must be one of the server's chat models");
    }

    private static String ollamaUrl(String raw) {
        String url = raw == null || raw.isBlank() ? DEFAULT_OLLAMA_URL : raw.trim().replaceAll("/+$", "");
        if (!OLLAMA_URL.matcher(url).matches()) {
            throw ApiException.validation("baseUrl", "baseUrl must be http://localhost:<port> or http://127.0.0.1:<port>");
        }
        return url;
    }

    private static String checkTag(String model) {
        if (!OLLAMA_TAG.matcher(model).matches()) {
            throw ApiException.validation("model", "model must be an Ollama tag like qwen3.5:2b");
        }
        return model;
    }

    private String rulesVersion() {
        try {
            return ai.capabilities().path("rulesVersion").asString(null);
        } catch (AiServiceException e) {
            return null;
        }
    }

    @Override
    @Transactional(readOnly = true)
    public UUID defaultProviderId(UUID userId) {
        return providers.findByUserIdAndDefaultProviderTrue(userId).map(ModelProvider::getId).orElse(null);
    }

    @Override
    public ModelProvider loadFresh(UUID userId, UUID providerId) {
        ModelProvider p = providers.findByIdAndUserId(providerId, userId)
                .orElseThrow(() -> ApiException.notFound("provider"));
        String current;
        try {
            current = ai.capabilities().path("rulesVersion").asString(null);
        } catch (AiServiceException e) {
            return p;
        }
        if (current != null && !Objects.equals(current, p.getProfileRulesVersion())) {
            JsonNode profile = ai.profile(p.getKind().name(), p.getModel(), p.getProfileOverrides());
            return tx.execute(s -> {
                ModelProvider fresh = providers.findForUpdate(p.getId()).orElse(null);
                if (fresh == null) return p; // removed meanwhile: the turn goes on with what it read
                // The profile belongs to the model and overrides it was resolved for; if those changed meanwhile,
                // the row already has the profile of its new model.
                if (fresh.getModel().equals(p.getModel())
                        && Objects.equals(fresh.getProfileOverrides(), p.getProfileOverrides())) {
                    fresh.setModelProfile(profile);
                    fresh.setProfileRulesVersion(current);
                }
                return fresh;
            });
        }
        return p;
    }

    @Override
    public ProviderDto toDto(ModelProvider p) {
        return toDto(p, features.capabilitiesOrNull());
    }

    /** `caps` null = the AI service is down: features unknown, shown as off. */
    private static ProviderDto toDto(ModelProvider p, JsonNode caps) {
        boolean known = caps != null;
        // A HOST row while host chat is off cannot answer: no chat features, shown as FAILED with what to do.
        // Only the DTO says so; the stored status comes back when the built-in model is installed again.
        boolean hostOff = p.getKind() == ProviderKind.HOST && known && !AiFeatures.on(caps, HOST_CHAT);
        boolean chat = !hostOff;
        boolean documents = chat && known && AiFeatures.on(caps, AiFeatures.Feature.DOCUMENTS);
        boolean web = chat && known && AiFeatures.on(caps, AiFeatures.Feature.WEB_SEARCH);
        boolean images = p.getKind() == ProviderKind.HOST && known && AiFeatures.on(caps, AiFeatures.Feature.IMAGES);
        return new ProviderDto(p.getId(), p.getName(), p.getKind(), ProviderKindSide.of(p.getKind()), p.getBaseUrl(),
                p.getModel(), p.getApiKeyEncrypted() != null, p.isDefaultProvider(),
                hostOff ? ProviderStatus.FAILED : p.getStatus(), p.getLastTestedAt(),
                hostOff ? AiFeatures.message(HOST_CHAT, caps) : p.getLastTestMessage(), p.getModelProfile(),
                new ProviderDto.Features(chat, documents, web, chat, images), p.getCreatedAt());
    }
}
