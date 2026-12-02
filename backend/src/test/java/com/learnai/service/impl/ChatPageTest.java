package com.learnai.service.impl;

import com.learnai.entity.Message;
import com.learnai.entity.enums.MessageRole;
import com.learnai.entity.enums.MessageStatus;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.node.ObjectNode;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static org.assertj.core.api.Assertions.assertThat;

/** "Make me a document with everything in this chat": which answers, in what form, with which source numbers. */
class ChatPageTest {

    private final List<Message> path = new ArrayList<>();

    private Message user(String content, String modelInput) {
        Message m = Message.builder().id(UUID.randomUUID()).role(MessageRole.USER).content(content)
                .modelInput(modelInput).meta(JSON.createObjectNode())
                .parentId(path.isEmpty() ? null : path.getLast().getId()).build();
        path.add(m);
        return m;
    }

    private Message answer(String content, MessageStatus status, String meta) {
        Message m = Message.builder().id(UUID.randomUUID()).role(MessageRole.ASSISTANT).content(content)
                .status(status).meta((ObjectNode) JSON.readTree(meta)).parentId(path.getLast().getId()).build();
        path.add(m);
        return m;
    }

    @Test
    void everyRealAnswerBecomesASectionWithMergedSources() {
        user("what is the mekong?", null);
        answer("The Mekong is long [1][2].", MessageStatus.COMPLETE, """
                {"sources":[{"n":1,"kind":"WEB","title":"A","url":"https://a.org","snippet":""},
                            {"n":2,"kind":"DOC","title":"notes.pdf","documentId":"%s","chunkId":"%s","snippet":""}]}"""
                .formatted(UUID.randomUUID(), UUID.randomUUID()));
        Message first = path.getLast();
        user("in khmer", null);
        answer("ទន្លេ", MessageStatus.COMPLETE, "{\"translatedFrom\":\"%s\"}".formatted(first.getId()));
        user("make it a page", null);
        answer("I started a page.", MessageStatus.COMPLETE, "{\"page\":{\"action\":\"CREATE\"}}");
        user("how do I hurt myself", null);
        answer("Please talk to someone.", MessageStatus.COMPLETE, "{\"guard\":{\"action\":\"SUPPORT\"}}");
        user("bomb", null);
        answer("I can't help.", MessageStatus.BLOCKED, "{}");
        user("តើទន្លេសាបជាអ្វី?", "what is the tonle sap?");
        Message last = answer("ទន្លេសាប", MessageStatus.STOPPED, """
                {"sources":[{"n":1,"kind":"WEB","title":"B","url":"https://b.org","snippet":""},
                            {"n":2,"kind":"WEB","title":"A again","url":"https://a.org","snippet":""}]}""");
        last.setOriginalContent("The Tonle Sap is a lake [1, 2]. Code `[1]` stays.\n```\n[2]\n```");

        List<ChatPage.Answer> answers = ChatPage.answers(path);
        assertThat(answers).extracting(a -> a.answer().getId()).containsExactly(first.getId(), last.getId());
        ChatPage.Built b = ChatPage.build(answers, 60_000, false);
        assertThat(b.content()).isEqualTo("""
                ## What is the mekong?

                The Mekong is long [1][2].

                ## What is the tonle sap?

                The Tonle Sap is a lake [3, 1]. Code `[1]` stays.
                ```
                [2]
                ```""");
        assertThat(b.sources()).hasSize(3);
        assertThat(b.sources().get(2).path("url").asString()).isEqualTo("https://b.org");
        assertThat(b.sources().get(1).path("kind").asString()).isEqualTo("DOC");
        assertThat(b.lastAnswerId()).isEqualTo(last.getId());
    }

    @Test
    void aFullPageDropsTheOldestAnswersAndSaysSo() {
        for (int i = 0; i < 3; i++) {
            user("q" + i, null);
            answer("x".repeat(100) + i, MessageStatus.COMPLETE, "{}");
        }
        ChatPage.Built b = ChatPage.build(ChatPage.answers(path), 300, false);
        assertThat(b.content()).startsWith(ChatPage.LEFT_OUT).doesNotContain("## Q0").contains("## Q1").contains("## Q2");
        // A Khmer chat gets the note in Khmer.
        assertThat(ChatPage.build(ChatPage.answers(path), 300, true).content()).startsWith(ChatPage.LEFT_OUT_KM);
        assertThat(ChatPage.khmer("ធ្វើឯកសារពីអ្វីៗទាំងអស់ in this chat")).isTrue();
        assertThat(ChatPage.khmer("make me a document of all of it")).isFalse();
    }

    @Test
    void theHeadingIsOneShortLine() {
        Message u = Message.builder().content("  ## tell me\n\nabout " + "ក".repeat(200)).build();
        String q = ChatPage.question(u);
        assertThat(q).startsWith("Tell me about ក").endsWith("…").doesNotContain("\n");
        assertThat(q.codePointCount(0, q.length())).isEqualTo(ChatPage.MAX_QUESTION);
    }
}
