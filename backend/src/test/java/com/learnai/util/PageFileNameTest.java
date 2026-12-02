package com.learnai.util;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/** §6.13 export file name. */
class PageFileNameTest {

    @Test
    void khmerTitleIsKeptAsWritten() {
        assertThat(PageFileName.of("ប្រវត្តិ អង្គរវត្ត", "md")).isEqualTo("ប្រវត្តិ អង្គរវត្ត.md");
    }

    @Test
    void longTitleIsCutToEightyCharacters() {
        String name = PageFileName.of("a".repeat(300), "docx");
        assertThat(name).isEqualTo("a".repeat(80) + ".docx");
    }

    @Test
    void onlyForbiddenCharactersGiveUntitled() {
        assertThat(PageFileName.of("/\\:*?\"<>|", "md")).isEqualTo("Untitled page.md");
        assertThat(PageFileName.of("   ", "md")).isEqualTo("Untitled page.md");
        assertThat(PageFileName.of(null, "md")).isEqualTo("Untitled page.md");
        assertThat(PageFileName.of("...", "md")).isEqualTo("Untitled page.md");
    }

    @Test
    void punctuationThatIsAllowedStays() {
        assertThat(PageFileName.of("!!! ,,, ---", "md")).isEqualTo("!!! ,,, ---.md");
    }

    @Test
    void forbiddenControlAndZeroWidthCharactersAreRemoved() {
        assertThat(PageFileName.of("a/b\\c:d*e?f\"g<h>i|j\tk\u0000l​m‌n‍o\u0085p", "md"))
                .isEqualTo("abcdefghijklmnop.md");
    }

    @Test
    void leadingDotsAreRemoved() {
        assertThat(PageFileName.of(".hidden", "md")).isEqualTo("hidden.md");
        assertThat(PageFileName.of(" . . notes", "md")).isEqualTo("notes.md");
    }

    @Test
    void emojiIsNeverSplit() {
        String family = "👨‍👩‍👧"; // ZWJ sequence, zero-width joiners removed
        assertThat(PageFileName.of("Notes 📚", "md")).isEqualTo("Notes 📚.md");
        // 📚 is two UTF-16 units but one code point: the first one fits in 80, the second is dropped whole.
        assertThat(PageFileName.cut("a".repeat(79) + "📚📚")).isEqualTo("a".repeat(79) + "📚");
        assertThat(PageFileName.of(family, "md")).doesNotContain("‍");
        String flags = "a".repeat(79) + "🇰🇭";
        assertThat(PageFileName.cut(flags)).isEqualTo("a".repeat(79)); // a flag is one cluster of two code points
    }

    @Test
    void textIsNormalisedToNfc() {
        assertThat(PageFileName.of("Café", "md")).isEqualTo("Café.md");
    }

    @Test
    void neverCutsRightAfterTheCoengSign() {
        // 79 letters then ក្ក: a cut after 80 code points would end on the coeng sign U+17D2.
        String title = "a".repeat(79) + "ក្កខ";
        String cut = PageFileName.cut(title);
        assertThat(cut).doesNotEndWith("្");
        assertThat(cut.codePointCount(0, cut.length())).isLessThanOrEqualTo(80);
        assertThat(PageFileName.of(title, "md")).isEqualTo("a".repeat(79) + ".md");
    }
}
