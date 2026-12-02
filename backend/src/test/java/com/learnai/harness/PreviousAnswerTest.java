package com.learnai.harness;

import com.learnai.client.AiServiceClient;
import com.learnai.config.AppProperties;
import com.learnai.entity.Message;
import com.learnai.entity.enums.MessageRole;
import com.learnai.entity.enums.MessageStatus;
import com.learnai.harness.task.TaskHandlers;
import com.learnai.mapper.MessageMapper;
import com.learnai.repository.ChatRepository;
import com.learnai.repository.HarnessTurnRepository;
import com.learnai.repository.MessageRepository;
import com.learnai.service.ProviderService;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.Limit;
import tools.jackson.databind.JsonNode;

import java.util.List;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** A rewrite chip (Shorter, As a table, In Khmer, Continue …) gets the previous answer's sources and finish reason. */
class PreviousAnswerTest {

    private final UUID chat = UUID.randomUUID();
    private final MessageRepository messages = mock(MessageRepository.class);
    private final Message question = message(MessageRole.USER, null, MessageStatus.COMPLETE, "{}");
    private final Message answer = message(MessageRole.ASSISTANT, question.getId(), MessageStatus.COMPLETE, """
            {"finishReason":"LENGTH","sources":[{"n":1,"kind":"WEB","title":"Angkor","url":"https://a.org",
             "snippet":"Built in the 12th century.","score":0.8}]}""");
    private final TurnRunner runner = new TurnRunner(mock(HarnessTurnRepository.class), mock(ChatRepository.class),
            messages, mock(TurnStore.class), mock(TurnFinalizer.class), mock(TurnOutcomeService.class),
            new TurnRegistry(), mock(TurnContext.class), mock(HistoryBuilder.class), mock(ProviderService.class),
            mock(AiServiceClient.class), mock(MessageMapper.class), JSON, mock(AppProperties.class),
            mock(TaskHandlers.class), mock(PageLink.class), mock(com.learnai.service.PageService.class));

    private Message message(MessageRole role, UUID parent, MessageStatus status, String meta) {
        return Message.builder().id(UUID.randomUUID()).chatId(chat).parentId(parent).role(role).content("text")
                .status(status).meta(JSON.readTree(meta)).build();
    }

    private HistoryBuilder.History history(UUID parentId, Message... all) {
        when(messages.findByChatIdOrderByCreatedAtAsc(eq(chat), any(Limit.class))).thenReturn(List.of(all));
        return new HistoryBuilder(messages).build(chat, parentId);
    }

    @Test
    void theParentAnswerIsSentWithItsSourcesAndTheLengthCut() {
        HistoryBuilder.History h = history(answer.getId(), question, answer);
        assertThat(h.previousAnswer()).isSameAs(answer);
        JsonNode p = runner.previousAnswer(h.previousAnswer());
        assertThat(p.path("messageId").asString()).isEqualTo(answer.getId().toString());
        assertThat(p.path("status").asString()).isEqualTo("COMPLETE");
        assertThat(p.path("finishReason").asString()).isEqualTo("LENGTH");
        assertThat(p.path("truncated").asBoolean()).isTrue();
        assertThat(p.path("sources")).isEqualTo(answer.getMeta().path("sources"));
    }

    @Test
    void noAnswerToRewriteGivesNull() {
        Message blocked = message(MessageRole.ASSISTANT, question.getId(), MessageStatus.BLOCKED, "{}");
        assertThat(history(blocked.getId(), question, blocked).previousAnswer()).isNull();
        assertThat(history(question.getId(), question).previousAnswer()).isNull(); // parent is a user message
        assertThat(history(null).previousAnswer()).isNull(); // first message of a chat
        assertThat(runner.previousAnswer(null).isNull()).isTrue();
        Message plain = message(MessageRole.ASSISTANT, question.getId(), MessageStatus.STOPPED, "{}");
        JsonNode p = runner.previousAnswer(history(plain.getId(), question, plain).previousAnswer());
        assertThat(p.path("finishReason").isNull()).isTrue();
        assertThat(p.path("truncated").asBoolean()).isFalse();
        assertThat(p.path("sources").isArray()).isTrue();
    }
}
