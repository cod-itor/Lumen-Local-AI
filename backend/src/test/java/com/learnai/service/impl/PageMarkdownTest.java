package com.learnai.service.impl;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

import java.util.List;

import static com.learnai.FeatureTestSupport.JSON;
import static org.assertj.core.api.Assertions.assertThat;

/** §6.13 rule R5 on import and the Markdown export. */
class PageMarkdownTest {

    private static final JsonNode SOURCES = JSON.readTree("""
            [{"n":1,"kind":"WEB","title":"Angkor [site]","url":"https://example.org/a"},
             {"n":2,"kind":"DOC","title":"Notes","url":null},
             {"n":3,"kind":"WEB","title":"Gone","url":"https://example.org/c"}]""");

    @Test
    void sectionsAreTheLevelTwoHeadingsOutsideCode() {
        assertThat(PageMarkdown.sectionCount(null)).isZero();
        assertThat(PageMarkdown.sectionCount("Intro only.")).isZero();
        assertThat(PageMarkdown.sectionCount("""
                Intro.

                ## One
                ### Sub
                ```
                ## not a heading
                ```
                   ## Two
                ##Three is not a heading
                ## Three""")).isEqualTo(3);
    }

    @Test
    void bomAndLineEndingsAreNormalised() {
        assertThat(PageMarkdown.normalizeLines("﻿a\r\nb\rc\n")).isEqualTo("a\nb\nc\n");
    }

    @Test
    void frontMatterIsRemovedOnlyWhenClosed() {
        assertThat(PageMarkdown.withoutFrontMatter("---\ntitle: x\n---\n# Hi\n")).isEqualTo("# Hi\n");
        assertThat(PageMarkdown.withoutFrontMatter("---\ntitle: x\n...\nbody")).isEqualTo("body");
        assertThat(PageMarkdown.withoutFrontMatter("---\nnot closed\n")).isNull();
        assertThat(PageMarkdown.withoutFrontMatter("text\n---\n")).isNull();
    }

    @Test
    void firstLevelOneHeadingIsTheTitleAndHeadingsShift() {
        var im = PageMarkdown.importMarkdown("# Rivers #\n\nIntro.\n\n# Mekong\n\nText.\n\n## Delta\n");
        assertThat(im.title()).isEqualTo("Rivers");
        assertThat(im.text()).isEqualTo("Intro.\n\n## Mekong\n\nText.\n\n### Delta\n");
    }

    @Test
    void deepHeadingsMoveUpToLevelTwo() {
        var im = PageMarkdown.importMarkdown("### One\ntext\n#### Two\n");
        assertThat(im.title()).isNull();
        assertThat(im.text()).isEqualTo("## One\ntext\n### Two\n");
    }

    @Test
    void codeFencesAreNotHeadings() {
        var im = PageMarkdown.importMarkdown("```\n# not a title\n```\n# Real\n## Part\n");
        assertThat(im.title()).isEqualTo("Real");
        assertThat(im.text()).isEqualTo("```\n# not a title\n```\n## Part\n");
        assertThat(PageMarkdown.importMarkdown("#hashtag\n").title()).isNull();
    }

    @Test
    void exportAddsTheTitleOnce() {
        assertThat(PageMarkdown.export("Rivers", "## Mekong\nLong.", List.of()))
                .isEqualTo("# Rivers\n\n## Mekong\nLong.\n");
        assertThat(PageMarkdown.export("Rivers", "\n# Own title\nText\n", List.of()))
                .isEqualTo("\n# Own title\nText\n");
        assertThat(PageMarkdown.export("Rivers", "", List.of())).isEqualTo("# Rivers\n\n");
    }

    @Test
    void sourcesListOnlyNumbersStillInTheText() {
        String content = "Angkor is old [1]. Notes say so [2, 1].\n\n```\ncode [3]\n```\n[4] is unknown.\n";
        List<JsonNode> used = PageMarkdown.sourcesToList(content, SOURCES);
        assertThat(used).extracting(s -> s.path("n").asInt()).containsExactly(1, 2);
        assertThat(PageMarkdown.export("Angkor", content, used)).isEqualTo("# Angkor\n\n" + content
                + "\n## Sources\n\n1. [Angkor \\[site\\]](https://example.org/a)\n2. Notes\n");
    }

    @Test
    void noSourcesWithoutMarkersOrWithAnExistingSourcesHeading() {
        assertThat(PageMarkdown.sourcesToList("No markers. [link](https://x.org) [1](https://y.org)", SOURCES))
                .isEmpty();
        assertThat(PageMarkdown.sourcesToList("Text [1].\n\n## Sources\n\n1. Angkor\n", SOURCES)).isEmpty();
        assertThat(PageMarkdown.sourcesToList("Text [1].", JSON.readTree("[]"))).isEmpty();
        assertThat(PageMarkdown.sourcesToList("Text [1].", null)).isEmpty();
    }

    @Test
    void exportedMarkdownImportsBackToTheSameContent() {
        String content = "Intro.\n\n## One\n\nText [1].\n\n### Detail\n";
        var im = PageMarkdown.importMarkdown(PageMarkdown.export("Title", content, List.of()));
        assertThat(im.title()).isEqualTo("Title");
        assertThat(im.text()).isEqualTo(content);
    }

    /** QA: {@code [x](javascript:alert(1))} came through page-source untouched. */
    @Test
    void importedLinksKeepOnlyHttpHttpsAndMailto() {
        assertThat(PageMarkdown.safeLinks("[x](javascript:alert(1)) and [ok](https://a.org/p_(1)) end"))
                .isEqualTo("x and [ok](https://a.org/p_(1)) end");
        assertThat(PageMarkdown.safeLinks("![pic](data:image/png;base64,AAA) [m](mailto:a@b.org \"t\")"))
                .isEqualTo("pic [m](mailto:a@b.org \"t\")");
        assertThat(PageMarkdown.safeLinks("[a]( JaVa\tScript:x) [b](<javascript:x>) [c](&#x6A;avascript:x) [d](notes.md)"))
                .isEqualTo("a b c d");
        assertThat(PageMarkdown.safeLinks("[a [b] c](vbscript:x)")).isEqualTo("a [b] c");
        assertThat(PageMarkdown.safeLinks("<javascript:alert(1)> <https://a.org>"))
                .isEqualTo("javascript:alert(1) <https://a.org>");
        assertThat(PageMarkdown.safeLinks("[r]: javascript:alert(1)\n[s]: https://a.org\ntext"))
                .isEqualTo("[s]: https://a.org\ntext");
        // Code is never changed; raw HTML stays as it is (shown as text).
        String code = "`[x](javascript:y)`\n```\n[x](javascript:y)\n```\n<a href=\"javascript:y\">z</a>";
        assertThat(PageMarkdown.safeLinks(code)).isEqualTo(code);
        assertThat(PageMarkdown.safeLinks("ខ្មែរ [តំណ](javascript:x) ៗ")).isEqualTo("ខ្មែរ តំណ ៗ");
    }
}
