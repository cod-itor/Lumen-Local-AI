package com.learnai.harness;

import com.learnai.entity.Chat;
import com.learnai.entity.HarnessTurn;
import com.learnai.entity.Message;
import com.learnai.entity.enums.GenerationSide;
import com.learnai.entity.enums.MessageRole;
import com.learnai.entity.enums.MessageStatus;
import com.learnai.entity.enums.ProviderKind;
import com.learnai.entity.enums.Tab;
import com.learnai.entity.enums.Task;
import com.learnai.entity.enums.TurnStatus;
import com.learnai.mapper.MessageMapper;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.repository.MessageRepository;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.data.domain.Limit;
import tools.jackson.databind.JsonNode;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** "How this answer was made" (feature 06): the saved answer keeps the context window and the prompt's estimate. */
class AnswerContextMetaTest {

    private static final UUID USER = UUID.randomUUID();

    private static JsonNode savedMeta(JsonNode prepareContext) {
        Chat chat = Chat.builder().id(UUID.randomUUID()).userId(USER).tab(Tab.CHAT).build();
        Message question = Message.builder().id(UUID.randomUUID()).chatId(chat.getId()).role(MessageRole.USER)
                .content("q").meta(JSON.createObjectNode()).build();
        HarnessTurn t = HarnessTurn.builder().id(UUID.randomUUID()).userId(USER).providerId(UUID.randomUUID())
                .providerKind(ProviderKind.HOST).model("llama3.2").task(Task.MESSAGE)
                .generation(GenerationSide.SERVER).status(TurnStatus.FINALIZING).request(JSON.createObjectNode())
                .chatId(chat.getId()).userMessageId(question.getId()).prepareContext(prepareContext)
                .expiresAt(Instant.now().plusSeconds(600)).build();
        HarnessTurnRepository turnRows = mock(HarnessTurnRepository.class);
        ChatRepository chatRows = mock(ChatRepository.class);
        MessageRepository rows = mock(MessageRepository.class);
        when(turnRows.findForUpdate(t.getId())).thenReturn(Optional.of(t));
        when(chatRows.findForUpdate(chat.getId())).thenReturn(Optional.of(chat));
        when(rows.findById(question.getId())).thenReturn(Optional.of(question));
        when(rows.saveAndFlush(any())).thenAnswer(i -> i.getArgument(0));
        when(rows.findByChatIdOrderByCreatedAtAsc(eq(chat.getId()), any(Limit.class))).thenReturn(List.of(question));

        new TurnStore(turnRows, chatRows, rows, mock(MessageMapper.class), JSON).applyMessage(t.getId(),
                List.of(TurnStatus.FINALIZING), TurnStatus.COMPLETED, new TurnStore.MessageResult("An answer.", null,
                        null, MessageStatus.COMPLETE, null, null, null, null, "STOP", null), null);

        ArgumentCaptor<Message> saved = ArgumentCaptor.forClass(Message.class);
        verify(rows, atLeastOnce()).saveAndFlush(saved.capture());
        return saved.getAllValues().stream().filter(m -> m.getRole() == MessageRole.ASSISTANT).findFirst()
                .orElseThrow().getMeta();
    }

    @Test
    void theAnswerKeepsTheContextWindowAndThePromptEstimate() {
        JsonNode meta = savedMeta(JSON.readTree("""
                {"params":{"numCtx":8192},"metrics":{"estimatedPromptTokens":2310}}"""));
        assertThat(meta.path("contextWindow").asInt()).isEqualTo(8192);
        assertThat(meta.path("estimatedPromptTokens").asInt()).isEqualTo(2310);
    }

    @Test
    void unknownValuesAreNull() {
        for (JsonNode ctx : new JsonNode[] {null, JSON.createObjectNode(), JSON.readTree("""
                {"params":{"numCtx":"8192"},"metrics":{"estimatedPromptTokens":0}}""")}) {
            JsonNode meta = savedMeta(ctx);
            assertThat(meta.has("contextWindow")).isTrue();
            assertThat(meta.get("contextWindow").isNull()).isTrue();
            assertThat(meta.get("estimatedPromptTokens").isNull()).isTrue();
            assertThat(meta.has("customInstructions")).isFalse();
        }
    }

    @Test
    void customInstructionsAreCopiedAsIsAndNoneIsLeftOut() {
        JsonNode meta = savedMeta(JSON.readTree("""
                {"customInstructions":{"used":false,"reason":"BLOCKED","removed":1,"categories":["violence"]}}"""));
        assertThat(meta.get("customInstructions")).isEqualTo(JSON.readTree("""
                {"used":false,"reason":"BLOCKED","removed":1,"categories":["violence"]}"""));
        assertThat(savedMeta(JSON.readTree("""
                {"customInstructions":{"used":false,"reason":"NONE"}}""")).has("customInstructions")).isFalse();
        assertThat(savedMeta(JSON.readTree("""
                {"customInstructions":"USED"}""")).has("customInstructions")).isFalse();
    }
}
