package com.learnai.service.impl;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.dto.request.MessageRequests;
import com.learnai.dto.response.TranslationDto;
import com.learnai.entity.Feedback;
import com.learnai.entity.Message;
import com.learnai.entity.enums.MessageRole;
import com.learnai.exception.ApiException;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.FeedbackRepository;
import com.learnai.repository.MessageRepository;
import com.learnai.service.MessageService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.JsonNodeFactory;
import tools.jackson.databind.node.ObjectNode;

import java.time.Instant;
import java.util.UUID;

@Service
@RequiredArgsConstructor
public class MessageServiceImpl implements MessageService {

    static final int MAX_REASON = 500;

    private final MessageRepository messages;
    private final ChatRepository chats;
    private final FeedbackRepository feedback;
    private final AiFeatures features;
    private final AiServiceClient ai;
    private final TransactionTemplate tx;

    @Override
    @Transactional
    public void rate(UUID userId, UUID messageId, MessageRequests.Rate r) {
        Message m = assistantMessage(userId, messageId);
        if (r.rating() == null || (r.rating() != 1 && r.rating() != -1)) {
            throw ApiException.validation("rating", "rating is 1 or -1.");
        }
        String reason = r.reason() == null || r.reason().isBlank() ? null : r.reason().strip();
        if (reason != null && reason.codePointCount(0, reason.length()) > MAX_REASON) {
            throw ApiException.validation("reason", "A reason is at most 500 characters.");
        }
        Instant now = Instant.now();
        Feedback f = feedback.findById(m.getId())
                .orElseGet(() -> Feedback.builder().messageId(m.getId()).createdAt(now).build());
        f.setUserId(userId);
        f.setRating(r.rating().shortValue());
        f.setReason(reason);
        f.setUpdatedAt(now);
        feedback.save(f);
    }

    @Override
    public TranslationDto translate(UUID userId, UUID messageId, MessageRequests.Translate r) {
        String target = r.target();
        Plan plan = tx.execute(s -> plan(assistantMessage(userId, messageId), target));
        if (plan.ready() != null) return new TranslationDto(messageId, target, plan.ready());

        features.require(AiFeatures.Feature.TRANSLATION);
        String text = ai.translate(plan.source(), plan.sourceLanguage(), target).path("text").asString(""); // no tx

        tx.executeWithoutResult(s -> messages.findById(messageId).ifPresent(m -> {
            ObjectNode t = m.getTranslations() instanceof ObjectNode o ? o.deepCopy()
                    : JsonNodeFactory.instance.objectNode();
            t.put(target, text);
            m.setTranslations(t);
            messages.save(m);
        }));
        return new TranslationDto(messageId, target, text);
    }

    /** What to send to the translator, or the text to answer right away. */
    record Plan(String ready, String source, String sourceLanguage) {}

    static Plan plan(Message m, String target) {
        JsonNode cached = m.getTranslations() == null ? null : m.getTranslations().path(target);
        if (cached != null && cached.isString() && !cached.asString().isBlank()) {
            return new Plan(cached.asString(), null, null);
        }
        String content = m.getContent() == null ? "" : m.getContent();
        if ("EN".equals(target) && m.getOriginalContent() != null && !m.getOriginalContent().isBlank()) {
            return new Plan(m.getOriginalContent(), null, null);
        }
        if (content.isBlank()) throw ApiException.validation("id", "This answer has no text to translate.");
        String language = isKhmer(content) ? "KM" : "EN";
        if (language.equals(target)) return new Plan(content, null, null);
        return new Plan(null, content, language);
    }

    /** Khmer when at least a third of the letters are Khmer script (U+1780–U+17FF). */
    static boolean isKhmer(String s) {
        long letters = s.codePoints().filter(Character::isLetter).count();
        long khmer = s.codePoints().filter(c -> c >= 0x1780 && c <= 0x17FF).count();
        return letters > 0 && khmer * 3 >= letters;
    }

    /** The caller's assistant message: 404 for another person's, 400 for a user message. */
    private Message assistantMessage(UUID userId, UUID messageId) {
        Message m = messages.findById(messageId)
                .filter(x -> chats.findByIdAndUserId(x.getChatId(), userId).isPresent())
                .orElseThrow(() -> ApiException.notFound("message"));
        if (m.getRole() != MessageRole.ASSISTANT) {
            throw ApiException.validation("id", "Only an answer can be rated or translated.");
        }
        return m;
    }
}
