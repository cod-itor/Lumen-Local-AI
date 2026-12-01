# ruff: noqa: F811 — the fixtures imported from test_features / test_web_default are used as parameters
"""Source talk in WEB and RAG answers (rules/harness.yaml → style: sourceNarration, sourceTalkSentences,
sourceTalkWords, sourceLabelLead, referenceListHeader) and one source per page / one name per site. The texts are
real llama3.2 answers from live runs. Fakes only: no model, no network."""

from __future__ import annotations

import dataclasses

import pytest

from app.harness import source_labels
from app.web import evidence
from tests.test_features import _events, _finalize, isolated, live, rembg_home, up  # noqa: F401
from tests.test_web_default import QUESTION, _chunk, _req, web  # noqa: F401

SOURCES = [
    {
        "n": 1,
        "kind": "WEB",
        "siteName": "Wikipedia",
        "title": "Canberra - Wikipedia",
        "url": "https://en.wikipedia.org/wiki/Canberra",
    },
    {
        "n": 2,
        "kind": "WEB",
        "siteName": "Britannica",
        "title": "Canberra | History, Map, Population, Climate, & Facts | Britannica",
        "url": "https://www.britannica.com/place/Canberra",
    },
    {"n": 3, "kind": "WEB", "siteName": "Brave Search", "title": "Australia", "url": "https://search.brave.com/x"},
    {
        "n": 4,
        "kind": "WEB",
        "siteName": "dictionary.cambridge.org",
        "title": "CAPITAL | meaning",
        "url": "https://dictionary.cambridge.org/c",
    },
]


def _clean(text: str, rules, sources=SOURCES) -> str:
    style = rules.harness["style"]
    out = source_labels.clean(text, style, rules.patterns["style.sourceNarration"], sources)
    return source_labels.drop_source_talk(out, rules.patterns, style, sources)


CASES = [
    (  # the fact after "which states that" stays, with the citation of the removed words
        "Angkor Wat was built in the 12th century [2]. This information is supported by multiple sources, including "
        "[1], which states that Angkor Wat was constructed by King Suryavarman II under his reign from 1113 to about "
        "1150.",
        "Angkor Wat was built in the 12th century [2]. Angkor Wat was constructed by King Suryavarman II under his "
        "reign from 1113 to about 1150 [1].",
    ),
    (
        "King Suryavarman II built Angkor Wat [1].\n\nThis information is consistent across multiple sources, "
        "including [1], [2], [4], [5], and [6]. These sources all confirm that King Suryavarman II was the ruler of "
        "the Khmer Empire during the construction of Angkor Wat [5].",
        "King Suryavarman II built Angkor Wat [1].\n\nKing Suryavarman II was the ruler of the Khmer Empire during "
        "the construction of Angkor Wat [5].",
    ),
    (  # "this information … including [1]" goes; its [1] moves to the fact it was about
        "The sources agree that Angkor Wat was constructed by King Suryavarman II during the early 12th century. All "
        "the reference data snippets from different search results confirm this information, including [1].",
        "Angkor Wat was constructed by King Suryavarman II during the early 12th century [1].",
    ),
    (
        "The sources agree that Canberra is located in the Australian Capital Territory and has been the federal "
        "capital since 1927 [1].",
        "Canberra is located in the Australian Capital Territory and has been the federal capital since 1927 [1].",
    ),
    (
        "A capital is the city where the government sits [4]. This information is consistently mentioned across "
        "multiple sources, including Wikipedia and Cambridge Dictionary.",
        "A capital is the city where the government sits [4].",
    ),
    (
        "According to Wikipedia, Canberra is the capital city of Australia.",
        "Canberra is the capital city of Australia [1].",
    ),
    ("According to Wikipedia [1], Canberra is the capital city.", "Canberra is the capital city [1]."),
    (  # an appended reference list (real text, with its hard line breaks)
        "The capital of Australia is Canberra [1].\n\n[1] Canberra - Wikipedia  \n[2] Australian Capital Territory - "
        "Wikipedia  \n[3] Canberra - Wikipedia  \n[4] Canberra, Australian Capital Territory | Study Australia  \n "
        "Canberra | History, Map, Population, Climate, & Facts | Britannica [6]  \n[6] Australia | History, Cities, "
        "Population, Capital, Map, & Facts ... | Brave Search",
        "The capital of Australia is Canberra [1].",
    ),
    (
        "Canberra is the capital [1].\n\nSources:\n- [1] Canberra - Wikipedia\n- [2] Britannica",
        "Canberra is the capital [1].",
    ),
    ("Canberra is the capital [1].\n\n**Sources:** [1], [2]", "Canberra is the capital [1]."),
    (  # "- Source 3:" bullets: the label goes, the bullet keeps its fact and gets its number
        "Angkor Wat was built by Suryavarman II [3].\n\n- Source 3: Angkor Wat was built under the reign of King "
        "Suryavarman II (1113-1150 C.E.) [3].\n- **Source 2:** it took about 30 years.",
        "Angkor Wat was built by Suryavarman II [3].\n\n- Angkor Wat was built under the reign of King Suryavarman II "
        "(1113-1150 C.E.) [3].\n- It took about 30 years [2].",
    ),
]


@pytest.mark.parametrize(("text", "want"), CASES)
def test_source_talk_is_removed_and_facts_stay(rules, text, want):
    out = _clean(text, rules)
    assert out == want
    assert _clean(out, rules) == out  # idempotent


@pytest.mark.parametrize(
    ("text", "want"),
    [
        ("Canberra is the capital [1].", None),
        # it names the sources' agreement but adds a word ("builder") the rest lacks: kept (the safe side)
        (
            "Angkor Wat was built by King Suryavarman II [3]. Note that all these sources agree on King Suryavarman "
            "II as the builder of Angkor Wat.",
            None,
        ),
        # a closing sentence that ends with a citation is not a reference list
        ("Canberra was chosen in 1908 [1].\n\nIt became the capital - after Melbourne - in 1927 [2].", None),
        # code never changes
        ("Use `print()` [1].\n\n```\n[1] Canberra - Wikipedia\n[2] x - y\nThis information is supported.\n```", None),
        # the list is all there is: left alone
        ("[1] Canberra - Wikipedia\n[2] Britannica", "Canberra - Wikipedia [1]\nBritannica [2]"),
        # source talk around a new fact: the talk goes, the fact stays
        (
            "Canberra is the capital [1]. Several sources confirm that it was purpose-built as a compromise.",
            "Canberra is the capital [1]. It was purpose-built as a compromise.",
        ),
    ],
)
def test_text_that_is_not_only_source_talk_is_kept(rules, text, want):
    assert _clean(text, rules) == (want or text)


def test_source_talk_off_with_the_rules_panel_switch(rules):
    text = "Canberra is the capital [1]. This information is supported by multiple sources, including [1]."
    on = _finalize(text, "EN", {"pipeline": "WEB", "sources": [dict(SOURCES[0], text="Canberra is the capital.")]})
    assert "This information" not in on["content"]
    off = _finalize(
        text,
        "EN",
        {
            "pipeline": "WEB",
            "sources": [dict(SOURCES[0], text="Canberra is the capital.")],
            "rulesOff": ["quality.source_labels"],
        },
    )
    assert "This information is supported" in off["content"]


def test_chat_answers_are_not_touched(rules):
    text = "Canberra is the capital. This information is supported by multiple sources."
    assert _finalize(text, "EN")["content"] == text


# ---------------------------------------------------------------- one source per page, one name per site


@pytest.mark.parametrize(
    ("a", "b"),
    [
        ("https://en.wikipedia.org/wiki/Canberra", "http://en.m.wikipedia.org/wiki/Canberra/#History"),
        ("https://www.britannica.com/place/Canberra", "https://britannica.com/place/Canberra?utm_source=x"),
        ("https://example.org/a%20b", "https://example.org/a b"),
    ],
)
def test_page_key_is_the_same_for_one_page(a, b):
    assert evidence.page_key(a) == evidence.page_key(b) != ""


def test_page_key_keeps_different_pages_apart():
    assert evidence.page_key("https://en.wikipedia.org/wiki/Canberra") != evidence.page_key(
        "https://km.wikipedia.org/wiki/Canberra"
    )
    assert evidence.page_key("https://x.org/p?id=1") != evidence.page_key("https://x.org/p?id=2")


def test_one_name_per_site():
    src = [
        {"siteName": "Wikipedia", "url": "https://en.wikipedia.org/wiki/Canberra"},
        {"siteName": "en.wikipedia.org", "url": "https://en.m.wikipedia.org/wiki/Australian_Capital_Territory"},
        {"siteName": "km.wikipedia.org", "url": "https://km.wikipedia.org/wiki/x"},  # another site: its own name
        {"siteName": "Brave Search", "url": "https://search.brave.com/a"},
    ]
    evidence.same_site_names(src)
    assert [s["siteName"] for s in src] == ["Wikipedia", "Wikipedia", "km.wikipedia.org", "Brave Search"]


def test_pick_pages_reads_one_page_once(rules):
    res = [
        {"url": "https://en.wikipedia.org/wiki/Canberra", "title": "Canberra - Wikipedia"},
        {"url": "https://en.m.wikipedia.org/wiki/Canberra#History", "title": "Canberra"},
        {"url": "https://www.britannica.com/place/Canberra", "title": "Canberra | Britannica"},
    ]
    assert [p["url"] for p in evidence.pick_pages(res, rules)] == [res[0]["url"], res[2]["url"]]


async def test_sources_of_one_site_show_one_name(live, web):
    a, b = "https://en.wikipedia.org/wiki/A", "https://en.wikipedia.org/wiki/B"
    web["results"] = [{"url": a, "title": "A"}, {"url": b, "title": "B"}]
    web["pages"] = {
        a: [dataclasses.replace(_chunk(a, 0, 0.9), site_name="Wikipedia")],
        b: [_chunk(b, 0, 0.8)],  # named by its domain ("en.wikipedia.org")
    }
    events = await _events(_req(QUESTION))
    ctx = events[-1][1]["context"]
    assert [s["siteName"] for s in ctx["sources"]] == ["Wikipedia", "Wikipedia"]
    prompt = "\n".join(m["content"] for m in events[-1][1]["messages"])
    assert "| en.wikipedia.org |" not in prompt and prompt.count("| Wikipedia |") == 2


# ---------------------------------------------------------------- RAG: citation at the end, one source per passage run


@pytest.mark.parametrize(
    ("text", "want"),
    [
        (  # the owner's Documents answer: the marker in front of a file path moves behind it
            "`<APP_ID>`\n\n[1] `android/app/build.gradle.kts`\n\nThis placeholder is used to set the Android "
            "application ID, which is unique on Google Play [1].",
            "`<APP_ID>`\n\n`android/app/build.gradle.kts` [1]\n\nThis placeholder is used to set the Android "
            "application ID, which is unique on Google Play [1].",
        ),
        ("- [2] it is set in the Gradle file.", "- It is set in the Gradle file [2]."),
        ("[1][2] Both files set it.", "Both files set it [1][2]."),
        ("[1] `x` is the id [1].", "`x` is the id [1]."),  # the same number at the end already: only the front goes
        ("```\n[1] not a citation\n```", None),  # code never changes
    ],
)
def test_a_leading_citation_moves_to_the_end_of_its_line(rules, text, want):
    out = _clean(text, rules, [])
    assert out == (want or text)
    assert _clean(out, rules, []) == out


def test_rag_answers_get_the_same_step(rules):
    src = [{"n": 1, "kind": "DOC", "title": "README.md", "text": "Set <APP_ID> in android/app/build.gradle.kts."}]
    res = _finalize(
        "The placeholder is `<APP_ID>`.\n\n[1] It is set in `android/app/build.gradle.kts`.",
        "EN",
        {"pipeline": "RAG", "sources": src},
    )
    assert "\n[1]" not in res["content"] and "`android/app/build.gradle.kts` [1]." in res["content"]


def _hit(ordinal: int, start: int, end: int, page_text: str, doc: str = "d1", page: int | None = None, sim=0.5):
    from app.rag.retrieval import Hit

    return Hit(f"{doc}-{ordinal}", doc, page, ordinal, start, end, page_text[start:end], None, "EN", False, sim)


def test_adjacent_passages_of_one_file_are_one_source():
    from app.rag.retrieval import joined_text, merge_adjacent

    page = "Alpha one. Beta two. Gamma three. Delta four. Epsilon five."
    a, b, c = _hit(0, 0, 20, page, sim=0.6), _hit(1, 11, 33, page, sim=0.9), _hit(2, 34, 59, page, sim=0.4)
    other = _hit(1, 0, 10, "Other doc.", doc="d2", sim=0.8)
    far = _hit(5, 0, 10, "Far away x", sim=0.7)
    groups = merge_adjacent([b, other, far, c, a])  # in score order
    assert [[h.id for h in g] for g in groups] == [["d1-0", "d1-1", "d1-2"], ["d2-1"], ["d1-5"]]
    assert joined_text(groups[0]) == page  # the overlap "Beta two." is not repeated; a gap is one space
    rows = "## T\n\n| a |\n| b |"
    assert joined_text([_hit(0, 0, 4, rows), _hit(1, 6, 11, rows)]) == "## T\n| a |"  # a row starts a line


def test_passages_on_different_pages_stay_apart():
    from app.rag.retrieval import merge_adjacent

    assert len(merge_adjacent([_hit(0, 0, 5, "aaaaa", page=1), _hit(1, 0, 5, "bbbbb", page=2)])) == 2
