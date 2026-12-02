"""Failures from the live check of rules-b5dd989d6406 (Server agent, 2026-12-02), one test each with the exact
outputs: small talk cut mid-thought, a word count cut mid-phrase, Mekong lengths, unread sources listed, a
first-person preference, greetings translated by NLLB."""

from __future__ import annotations

import pytest

from app.harness import answer_format as AF
from app.harness import finalize as F
from tests.test_first_minute import _chat_fin

# ---------------------------------------------------------------- 1: small talk is never cut mid-thought

JOKE = (
    "Here's one: Why did the physicist break up with his girlfriend? (Wait for it...) "
    "Because there was no chemistry between them, only a lot of friction. I hope that made you smile!"
)
BORED = (
    "Feeling bored can be a drag. Here are some ideas to shake things up:\n\n"
    "- Learn a new word in Khmer and use it today.\n- Go for a short walk outside.\n"
    "- Try a quick puzzle or a riddle.\n- Write down three things you want to learn this week."
)


def _small(rules, msg):
    fmt = AF.small_talk(msg, msg, rules)
    assert fmt.get("smallTalk")
    return fmt


async def test_a_joke_keeps_its_punchline(rules):
    res = await F.finalize(_chat_fin(JOKE, fmt=_small(rules, "tell me a joke")))
    assert res["status"] == "COMPLETED" and "only a lot of friction" in res["content"]
    assert not res["content"].rstrip().endswith(("...)", ":"))


async def test_a_list_of_suggestions_keeps_its_items(rules):
    res = await F.finalize(_chat_fin(BORED, fmt=_small(rules, "i'm bored")))
    out = res["content"]
    assert out.startswith("Feeling bored can be a drag.") and out.count("\n- ") + out.startswith("- ") == 4
    assert not out.rstrip().endswith(":")


def test_a_long_list_is_capped_by_items_not_by_its_lead_in(rules):
    items = "\n".join(f"- Idea number {i} for a quiet afternoon." for i in range(1, 10))
    out = AF.enforce(f"Here are some ideas:\n\n{items}", _small(rules, "i'm bored"))
    assert out.startswith("Here are some ideas:") and out.count("- Idea") == 6


def test_small_talk_asks_for_the_length_in_the_prompt_and_a_greeting_does_not(rules):
    assert "two or three sentences" in (AF.hint(_small(rules, "tell me a joke"), rules) or "")
    assert AF.hint(_small(rules, "hi"), rules) is None


def test_a_sentence_count_never_ends_on_a_lead_in_colon():
    fmt = {"sentences": 2}
    assert AF.enforce(BORED, fmt) == "Feeling bored can be a drag."


# ---------------------------------------------------------------- 2: a word count is cut where it reads as finished

SPRING = (
    "Spring Boot is an open-source Java framework for creating stand-alone, production-grade Spring-based "
    "applications that you can just run with very little configuration and almost no setup work at all [1]."
)


def test_a_comma_between_adjectives_is_not_a_clause_end(rules):
    out = AF.enforce(SPRING, {"maxWords": 20})
    assert (
        out == "Spring Boot is an open-source Java framework for creating stand-alone, production-grade Spring-based "
        "applications [1]."
    )
    assert AF.count_words(out) <= 20 and out.endswith("[1].") and "stand-alone, production-grade" in out
    last = out.removesuffix(" [1].").split()[-1]
    assert last.casefold() not in rules.harness["answerFormat"]["cut"]["danglingWords"]


def test_a_comma_before_a_new_clause_is_a_clause_end():
    s = "Photosynthesis turns light into chemical energy in green plants, which then use it to grow and make seeds."
    assert AF.enforce(s, {"maxWords": 12}) == "Photosynthesis turns light into chemical energy in green plants."


def test_one_sentence_over_the_limit_is_asked_again_on_the_second_attempt():
    assert AF.cuts_mid_sentence(SPRING, {"maxWords": 20})
    assert not AF.cuts_mid_sentence("Spring Boot runs Java apps. " + SPRING, {"maxWords": 20})
    assert not AF.cuts_mid_sentence(SPRING, {"maxWords": 20, "smallTalk": True})


async def test_finalize_asks_once_more_instead_of_cutting_mid_sentence(rules):
    req = _chat_fin(SPRING.replace(" [1]", ""), attempt=2, fmt={"maxWords": 20})
    res = await F.finalize(req)
    assert res["status"] == "SCHEMA_INVALID" and "20 words" in res["repairMessages"][-1]["content"]
    res = await F.finalize(_chat_fin(SPRING.replace(" [1]", ""), attempt=3, fmt={"maxWords": 20}))
    assert res["status"] == "COMPLETED" and AF.count_words(res["content"]) <= 20


# ---------------------------------------------------------------- 3: Mekong, three sources with three lengths


def _web(n, site, text, trust):
    return {"n": n, "kind": "WEB", "siteName": site, "title": site, "url": f"https://{site}/x", "chunkId": None,
            "text": text, "trust": trust}  # fmt: skip


MEKONG = [
    _web(1, "Wikipedia", "The Mekong is a trans-boundary river in East Asia and Southeast Asia. It is the world's "
         "twelfth-longest river and the third-longest in Asia with an estimated length of 4,909 km.", "HIGH"),
    _web(2, "atlas.co", "The Mekong River is about 4,350 km long and flows through six countries.", "MEDIUM"),
    _web(3, "Britannica", "The Mekong river rises in the Tibet Autonomous Region of China.", "HIGH"),
    _web(4, "DW", "The Mekong river, some 4,000 km long, feeds millions of people.", "MEDIUM"),
]  # fmt: skip
MEKONG_ANSWER = (
    "The Mekong River is approximately 4,350 kilometers long [2]. This length is reported by multiple sources, "
    "including [1] and [2], which both cite a length of around 4,350 kilometers. Source  also reports that the "
    "river flows through six countries."
)


def _web_req(content, sources):
    return {"task": "MESSAGE", "attempt": 1, "user": {"guardProfile": "STANDARD"},
            "context": {"pipeline": "WEB", "answerLanguage": "English", "outputLanguage": "EN", "sources": sources},
            "output": {"content": content, "finishReason": "STOP"}}  # fmt: skip


def test_units_and_uncited_sources_are_compared(rules):
    from app.harness import disagree

    (d,) = disagree.find("The Mekong River is approximately 4,350 kilometers long [2].", MEKONG, rules)
    assert (d.a, d.x) == (2, "4,350 kilometers")
    assert {(d.b, d.y), *d.more} == {(1, "4,909 km"), (4, "4,000 km")}


async def test_the_mekong_answer_leads_with_the_reference_value_and_names_every_source(rules):
    res = await F.finalize(_web_req(MEKONG_ANSWER, MEKONG))
    out = res["content"]
    assert res["status"] == "COMPLETED"
    assert out.startswith("The Mekong River is approximately 4,909 kilometers long [1].")
    assert "4,350 kilometers long" not in out.split("\n")[0]
    assert "reported by multiple sources" not in out and "Source  also" not in out and "which both cite" not in out
    assert "Sources differ" not in out  # the general line is off since 2026-12-02 (sourcesDisagree.enabled)


async def test_a_source_cited_for_a_number_it_does_not_give_loses_its_citation(rules):
    from app.harness import grounding as gv

    text = "Two sources, [1] and [2], give the Mekong River a length of 4,350 kilometers."
    out, rep = await gv.verify(text, MEKONG[:2], {}, rules.harness["grounding"], None)
    assert "[1]" not in out and "[2]" in out
    assert rep["sentences"][0]["citations"] == [2] and not rep["sentences"][0]["supported"]


def test_a_label_without_its_number_is_not_left_in_the_answer(rules):
    from app.harness import source_labels

    narration = rules.patterns.get("style.sourceNarration", [])
    out = source_labels.clean("It is long. Source  also reports that it feeds millions.", rules.harness["style"],
                              narration, MEKONG)  # fmt: skip
    assert out == "It is long. It feeds millions."


# ---------------------------------------------------------------- 4: Monument, unread and LOW sources, source talk


async def test_pages_that_were_not_read_are_not_sources_when_enough_were_read(rules, monkeypatch):
    from app.web import evidence

    text = "The Independence Monument in Phnom Penh is a 20-metre stupa-shaped tower built in 1958. " * 4
    read = {
        u: [evidence.WebChunk(f"c{i}", u, "Monument", u.split("/")[2], None, text, False, [1.0, 0.0])]
        for i, u in enumerate(["https://en.wikipedia.org/wiki/Independence_Monument", "https://www.britannica.com/x"])
    }

    async def fetch(url, title, published, r):
        return read.get(url, [])

    async def embed(texts):
        return [[1.0, 0.0] for _ in texts]

    monkeypatch.setattr(evidence, "_fetch_page", fetch)
    monkeypatch.setattr(evidence, "embed", embed)
    snip = "The Independence Monument is a landmark in Phnom Penh, Cambodia, and a popular stop for visitors."
    found = [{"url": u, "title": "Monument", "content": snip} for u in read] + [
        {"url": u, "title": "Monument", "content": snip}
        for u in ("https://www.youtube.com/watch?v=1", "https://www.reddit.com/r/cambodia/x",
                  "https://www.trip.com/travel-guide/x", "https://www.facebook.com/a/posts/1")
    ]  # fmt: skip
    ev = await evidence.gather("independence monument height", found, rules, picked=True)
    assert {c.url for c in ev.chunks} == set(read) and not any(c.snippet for c in ev.chunks)
    assert ev.skipped_snippets >= 1


def test_naming_the_sites_is_source_talk(rules):
    from app.harness import source_labels

    srcs = [_web(1, "Wikipedia", "The monument is 37 metres tall.", "HIGH"),
            _web(2, "YouTube", "A video about the monument.", "LOW")]  # fmt: skip
    text = (
        "The Independence Monument is 37 metres tall [1]. "
        "This information is reported by Wikipedia [1] and a Facebook post about the monument [2]."
    )
    out = source_labels.drop_source_talk(text, rules.patterns, rules.harness["style"], srcs)
    assert out == "The Independence Monument is 37 metres tall [1]."


# ---------------------------------------------------------------- 5: advice gets a balanced answer, no preference

STUDY_ANSWER = (
    "## Studying at night or in the morning\n\n"
    "I prefer studying at night. Morning study suits people who wake up rested, because the mind is fresh and "
    "there are fewer distractions. Night study suits people who focus better when the house is quiet. The best "
    "time is the one you can keep every day while still sleeping seven to nine hours."
)


@pytest.mark.parametrize(
    "msg", ["study at night or morning?", "which is better, studying in the morning or at night?", "រៀនយប់ ឬព្រឹក?"]
)
def test_advice_questions_get_the_balanced_format(rules, msg):
    fmt = AF.advice(msg, msg, rules)
    assert fmt.get("advice") and "no preference of your own" in AF.hint(fmt, rules)


@pytest.mark.parametrize("msg", ["what is photosynthesis", "how tall is the independence monument"])
def test_factual_questions_are_not_advice(rules, msg):
    assert AF.advice(msg, msg, rules) == {}


async def test_the_live_study_answer_loses_the_preference_and_the_heading(rules):
    fmt = AF.advice("study at night or morning?", "study at night or morning?", rules)
    res = await F.finalize(_chat_fin(STUDY_ANSWER, fmt=fmt))
    out = res["content"]
    assert res["status"] == "COMPLETED" and "#" not in out and "I prefer" not in out
    assert out.startswith("Morning study suits people who wake up rested")


def test_a_preference_is_never_the_whole_answer_removed(rules):
    assert AF.drop_preference("I prefer mornings.", rules) == "I prefer mornings."


# ---------------------------------------------------------------- 6: everyday phrases come from the table, not NLLB


@pytest.mark.parametrize(
    ("text", "src", "tgt", "want"),
    [
        ("good morning, how are you?", "EN", "KM", "អរុណសួស្តី តើអ្នកសុខសប្បាយជាទេ?"),
        ("Good night!", "EN", "KM", "រាត្រីសួស្តី!"),
        ("Thank you very much.", "EN", "KM", "អរគុណច្រើន។"),
        ("Happy New Year", "EN", "KM", "សួស្តីឆ្នាំថ្មី"),
        ("អរុណសួស្តី តើអ្នកសុខសប្បាយជាទេ?", "KM", "EN", "Good morning, how are you?"),
    ],
)
def test_phrase_sentences(rules, text, src, tgt, want):
    from app.models.translator import phrase_sentence

    assert phrase_sentence(text, src, tgt) == want


def test_a_sentence_with_other_words_goes_to_nllb(rules):
    from app.models.translator import phrase_sentence

    assert phrase_sentence("good morning, how was your exam?", "EN", "KM") is None


async def test_translate_to_khmer_good_morning_never_says_sunday(rules, monkeypatch):
    from app.harness import translate_answer
    from app.models import translator

    asked: list[list[str]] = []

    async def nllb(sentences, src, tgt):
        asked.append(sentences)
        return ["ថ្ងៃអាទិត្យល្អតើអ្នកមានសុខភាពយ៉ាងម៉េច?" for _ in sentences]

    monkeypatch.setattr(translator, "translate_sentences", nllb)
    monkeypatch.setattr(translator, "available", lambda: True)
    ev = await translate_answer.text_event("KM", "good morning, how are you?", {}, [], rules)
    assert ev["content"] == "អរុណសួស្តី តើអ្នកសុខសប្បាយជាទេ?" and asked == []
    mixed = await translator.translate_markdown("Good morning! Photosynthesis makes sugar.", "EN", "KM")
    assert mixed.startswith("អរុណសួស្តី!") and asked == [["Photosynthesis makes sugar."]]
