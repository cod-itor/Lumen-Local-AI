package com.learnai.service.impl;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.dto.request.MessageRequests;
import com.learnai.dto.response.TranslationDto;
import com.learnai.entity.Chat;
import com.learnai.entity.Feedback;
import com.learnai.entity.Message;
import com.learnai.entity.enums.MessageRole;
import com.learnai.exception.ApiException;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.FeedbackRepository;
import com.learnai.repository.MessageRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** API_CONTRACT §6.3: rating and translating an answer. */
class MessageServiceTest {

    private static final UUID USER = UUID.randomUUID();

    private final MessageRepository messages = mock(MessageRepository.class);
    private final ChatRepository chats = mock(ChatRepository.class);
    private final FeedbackRepository feedback = mock(FeedbackRepository.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final MessageServiceImpl service = new MessageServiceImpl(messages, chats, feedback, new AiFeatures(ai),
            ai, new TransactionTemplate(mock(PlatformTransactionManager.class)));

    private final Chat chat = Chat.builder().id(UUID.randomUUID()).userId(USER).build();
    private Message answer;

    @BeforeEach
    void setUp() {
        answer = Message.builder().id(UUID.randomUUID()).chatId(chat.getId()).role(MessageRole.ASSISTANT)
                .content("Rivers start in hills.").translations(JSON.createObjectNode()).build();
        when(messages.findById(answer.getId())).thenReturn(Optional.of(answer));
        when(chats.findByIdAndUserId(chat.getId(), USER)).thenReturn(Optional.of(chat));
        when(feedback.findById(any())).thenReturn(Optional.empty());
        when(ai.capabilities()).thenReturn(JSON.readTree("{\"features\":{\"translation\":true}}"));
    }

    private static int status(Throwable e) {
        return ((ApiException) e).getStatus().value();
    }

    // ------------------------------------------------------------------ feedback

    @Test
    void aRatingIsSavedWithATrimmedReason() {
        service.rate(USER, answer.getId(), new MessageRequests.Rate(-1, "  wrong "));
        ArgumentCaptor<Feedback> saved = ArgumentCaptor.forClass(Feedback.class);
        verify(feedback).save(saved.capture());
        assertThat(saved.getValue().getMessageId()).isEqualTo(answer.getId());
        assertThat(saved.getValue().getUserId()).isEqualTo(USER);
        assertThat(saved.getValue().getRating()).isEqualTo((short) -1);
        assertThat(saved.getValue().getReason()).isEqualTo("wrong");
        assertThat(saved.getValue().getCreatedAt()).isNotNull();
    }

    @Test
    void aNewRatingOverwritesTheOldOneAndKeepsItsCreationTime() {
        Instant created = Instant.now().minus(1, ChronoUnit.DAYS);
        Feedback old = Feedback.builder().messageId(answer.getId()).userId(USER).rating((short) -1).reason("wrong")
                .createdAt(created).updatedAt(created).build();
        when(feedback.findById(answer.getId())).thenReturn(Optional.of(old));
        service.rate(USER, answer.getId(), new MessageRequests.Rate(1, "   "));
        assertThat(old.getRating()).isEqualTo((short) 1);
        assertThat(old.getReason()).isNull();
        assertThat(old.getCreatedAt()).isEqualTo(created);
        assertThat(old.getUpdatedAt()).isAfter(created);
        verify(feedback).save(old);
    }

    @Test
    void anotherPersonsMessageIs404AndAUserMessageIs400() {
        assertThatThrownBy(() -> service.rate(UUID.randomUUID(), answer.getId(), new MessageRequests.Rate(1, null)))
                .satisfies(e -> assertThat(status(e)).isEqualTo(404));
        assertThatThrownBy(() -> service.rate(USER, UUID.randomUUID(), new MessageRequests.Rate(1, null)))
                .satisfies(e -> assertThat(status(e)).isEqualTo(404));
        answer.setRole(MessageRole.USER);
        assertThatThrownBy(() -> service.rate(USER, answer.getId(), new MessageRequests.Rate(1, null)))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.getStatus()).isEqualTo(HttpStatus.BAD_REQUEST);
                    assertThat(e.getCode()).isEqualTo("VALIDATION_ERROR");
                });
        verify(feedback, never()).save(any());
    }

    @Test
    void aBadRatingOrALongReasonIs400() {
        for (MessageRequests.Rate bad : new MessageRequests.Rate[] {new MessageRequests.Rate(0, null),
                new MessageRequests.Rate(2, null), new MessageRequests.Rate(-1, "ក".repeat(501))}) {
            assertThatThrownBy(() -> service.rate(USER, answer.getId(), bad)).as(bad.toString())
                    .satisfies(e -> assertThat(status(e)).isEqualTo(400));
        }
        service.rate(USER, answer.getId(), new MessageRequests.Rate(-1, "ក".repeat(500)));
    }

    // ------------------------------------------------------------------ translate

    @Test
    void anEnglishAnswerIsTranslatedOnceAndCached() {
        when(ai.translate("Rivers start in hills.", "EN", "KM")).thenReturn(JSON.readTree("{\"text\":\"ទន្លេ\"}"));
        TranslationDto t = service.translate(USER, answer.getId(), new MessageRequests.Translate("KM"));
        assertThat(t).isEqualTo(new TranslationDto(answer.getId(), "KM", "ទន្លេ"));
        assertThat(answer.getTranslations().path("KM").asString()).isEqualTo("ទន្លេ");
        verify(messages).save(answer);

        service.translate(USER, answer.getId(), new MessageRequests.Translate("KM")); // the cache
        verify(ai).translate(anyString(), anyString(), anyString());
    }

    @Test
    void englishOfAKhmerAnswerIsTheOriginalWithoutTheTranslator() {
        answer.setContent("ទន្លេចាប់ផ្តើមនៅលើភ្នំ។");
        answer.setOriginalContent("Rivers start in hills.");
        assertThat(service.translate(USER, answer.getId(), new MessageRequests.Translate("EN")).text())
                .isEqualTo("Rivers start in hills.");
        assertThat(service.translate(USER, answer.getId(), new MessageRequests.Translate("KM")).text())
                .isEqualTo("ទន្លេចាប់ផ្តើមនៅលើភ្នំ។");
        answer.setOriginalContent(null);
        when(ai.translate(anyString(), anyString(), anyString())).thenReturn(JSON.readTree("{\"text\":\"Rivers.\"}"));
        assertThat(service.translate(USER, answer.getId(), new MessageRequests.Translate("EN")).text())
                .isEqualTo("Rivers.");
        verify(ai).translate("ទន្លេចាប់ផ្តើមនៅលើភ្នំ។", "KM", "EN");
    }

    @Test
    void anAnswerAlreadyInTheTargetLanguageIsReturnedAsIs() {
        assertThat(service.translate(USER, answer.getId(), new MessageRequests.Translate("EN")).text())
                .isEqualTo("Rivers start in hills.");
        answer.setTranslations(JSON.valueToTree(Map.of("KM", "ទន្លេ")));
        assertThat(service.translate(USER, answer.getId(), new MessageRequests.Translate("KM")).text())
                .isEqualTo("ទន្លេ");
        verify(ai, never()).translate(anyString(), anyString(), anyString());
    }

    @Test
    void translationNotInstalledIs503WithTheFeature() {
        when(ai.capabilities()).thenReturn(JSON.readTree(
                "{\"features\":{\"translation\":false},\"featureReasons\":{\"translation\":\"notInstalled\"}}"));
        assertThatThrownBy(() -> service.translate(USER, answer.getId(), new MessageRequests.Translate("KM")))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.getStatus()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
                    assertThat(e.getCode()).isEqualTo("FEATURE_UNAVAILABLE");
                    assertThat(e.getDetails()).isEqualTo(Map.of("feature", "translation", "reason", "notInstalled"));
                });
        verify(ai, never()).translate(anyString(), anyString(), anyString());
        assertThat(answer.getTranslations().has("KM")).isFalse();
    }

    @Test
    void translateChecksTheOwnerAndTheRole() {
        assertThatThrownBy(() -> service.translate(UUID.randomUUID(), answer.getId(),
                new MessageRequests.Translate("KM"))).satisfies(e -> assertThat(status(e)).isEqualTo(404));
        answer.setRole(MessageRole.USER);
        assertThatThrownBy(() -> service.translate(USER, answer.getId(), new MessageRequests.Translate("KM")))
                .satisfies(e -> assertThat(status(e)).isEqualTo(400));
    }

    @Test
    void khmerIsDetectedByScript() {
        assertThat(MessageServiceImpl.isKhmer("ទន្លេ river")).isTrue();
        assertThat(MessageServiceImpl.isKhmer("The word ទន្លេ means river in Khmer.")).isFalse();
        assertThat(MessageServiceImpl.isKhmer("42")).isFalse();
    }
}
