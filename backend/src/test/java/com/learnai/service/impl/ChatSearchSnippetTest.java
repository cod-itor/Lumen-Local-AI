package com.learnai.service.impl;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class ChatSearchSnippetTest {

    @Test
    void aShortMessageIsShownWholeWithTheHitPlaced() {
        ChatServiceImpl.Snippet s = ChatServiceImpl.snippet("What is\n  PHOTOSYNTHESIS?", "photosynthesis", false, false);
        assertThat(s.text()).isEqualTo("What is PHOTOSYNTHESIS?");
        assertThat(s.text().substring(s.start(), s.start() + s.length())).isEqualTo("PHOTOSYNTHESIS");
    }

    @Test
    void longTextIsCutByCharactersOnBothSides() {
        String khmer = "ក".repeat(100) + "មេគង្គ" + "ខ".repeat(100);
        ChatServiceImpl.Snippet s = ChatServiceImpl.snippet(khmer, "មេគង្គ", false, false);
        assertThat(s.text()).isEqualTo("…" + "ក".repeat(60) + "មេគង្គ" + "ខ".repeat(60) + "…");
        assertThat(s.start()).isEqualTo(61);
    }

    @Test
    void anEmojiIsNeverSplitAndAnUnplacedHitShowsTheStart() {
        String text = "😀".repeat(70) + "x";
        ChatServiceImpl.Snippet s = ChatServiceImpl.snippet(text, "x", true, false);
        assertThat(s.text()).isEqualTo("…" + "😀".repeat(60) + "x");
        ChatServiceImpl.Snippet none = ChatServiceImpl.snippet("abc", "zz", false, true);
        assertThat(none.text()).isEqualTo("abc…");
        assertThat(none.start()).isNull();
    }
}
