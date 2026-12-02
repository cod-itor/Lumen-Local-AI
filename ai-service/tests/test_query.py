# ruff: noqa: F811 — the fixtures imported from the other test files are used as parameters
"""The search query (HARNESS.md §7.4.1): a message that stands alone is searched as it is (cleaned); earlier messages
are used only when the new one cannot stand alone, resolved from the last real question, never glued on."""

from __future__ import annotations

import pytest

from app.web.evidence import build_query, needs_context
from tests.test_features import _events, isolated, live, rembg_home, up  # noqa: F401
from tests.test_web_default import _req, _statuses, web  # noqa: F401

PM = "who is the prime minister of cambodia"
COMPLAINT = "didn't you do the web search how are you dont know"


async def _query(turns: list[str]) -> str | None:
    """Run the conversation; the first query the last turn searched, or None when it did not search."""
    history: list[dict] = []
    for text in turns[:-1]:
        history += [{"role": "user", "content": text}, {"role": "assistant", "content": "Here is the answer."}]
    req = _req(turns[-1], history)
    req["disabledRules"] = ["quality.smart_search"]  # every fact question searched: these check the search words
    events = await _events(req)
    tried = [s["web"]["query"] for s in _statuses(events) if s["stage"] == "SEARCHING"]
    return tried[0] if tried else None


@pytest.mark.parametrize(
    ("turns", "query"),
    [
        # the owner's case: a complete new question after a complaint is searched on its own
        (["what is the weather like in cambodia", COMPLAINT, "what is spring"], "what is spring"),
        # a complaint never becomes part of a query; it searches the last real question again
        (["what is the weather like in cambodia", COMPLAINT], "weather cambodia"),
        (["what is angkor wat", "tell me more"], "angkor wat"),
        ([PM, "how old is he"], "prime minister cambodia how old"),
        ([PM, "how old is he", "who was his wife"], "prime minister cambodia wife"),
        (["what is the capital of france", "and germany?"], "capital germany"),
        (["what is the weather like in cambodia", "right now"], "weather cambodia right now"),
        (["what is the weather like in cambodia", "what about Thailand"], "weather Thailand"),
        (["explain photosynthesis", "thx"], None),  # thanks: no search
        (["what is the weather like in cambodia", "thx bro, what about tomorrow"], "weather cambodia tomorrow"),
        (["who won the world cup in 2022", "and in 2018?"], "won world cup 2018"),
        (["who won the world cup", "and in 2018?"], "won world cup 2018"),
        (["what was the weather in phnom penh", "and in 2020?"], "weather phnom penh 2020"),
        (["how much is an iphone 15 in usd", "how much is that in riel"], "how much iphone 15 riel"),
        # a new unrelated question after each of them stands alone
        (["what is angkor wat", "tell me more", "what is the population of brazil"], "population brazil"),
        ([PM, "how old is he", "who invented the telephone"], "invented telephone"),
        (["what is the capital of france", "and germany?", "who is the PM of japan"], "PM japan"),
        (["what is the weather like in cambodia", "right now", "tell me about Pol Pot"], "Pol Pot"),
        (["explain photosynthesis", "thx", "who painted the mona lisa"], "painted mona lisa"),
    ],
)
async def test_queries_in_a_conversation(live, web, turns, query):
    assert await _query(turns) == query


@pytest.mark.parametrize(
    "text",
    [
        "what is spring",
        "who is the prime minister of Japan",
        "what is the population of brazil",
        "how does a vaccine work",
        "when did the khmer empire end",
        "Pol Pot",
        "weather in phnom penh tomorrow",
        "what is the tallest building in the world",
    ],
)
def test_a_complete_question_stands_alone(rules, text):
    assert not needs_context(text, rules)
    q = build_query(text, "what is the weather like in cambodia", rules)
    assert "cambodia" not in q.casefold() or "cambodia" in text.casefold()  # nothing from the earlier question


@pytest.mark.parametrize(
    "text",
    ["who was his wife?", "and in 2020?", "what about Thailand", "how tall is it?", "right now", "and germany?"],
)
def test_a_message_that_points_back_needs_context(rules, text):
    assert needs_context(text, rules)


def test_query_cleaning(rules):
    assert build_query("Can you please tell me the capital of Cambodia?", None, rules) == "capital Cambodia"
    assert build_query("what is the gold price today please", None, rules) == "gold price today"
    # two sentences: only the question part is searched
    q = build_query("I read about it in class today. What is Angkor Wat? Also, who built it?", None, rules)
    assert "." not in q and "?" not in q and "class" not in q
    long = build_query(" ".join(f"word{i}" for i in range(80)) + "?", None, rules)
    web = rules.harness["web"]
    assert len(long) <= int(web["queryMaxChars"]) and len(long.split()) <= int(web["queryMaxWords"])
    # a short question keeps its question words: "what is spring" is a better search than "spring"
    assert build_query("what is spring", None, rules) == "what is spring"


# ---------------------------------------------------------------- feature 15: framing, sanity gate, Khmer "and X?"


@pytest.mark.parametrize(
    ("text", "query"),
    [
        # ev-054: was "true or false"
        (
            "true or false: the great wall of china can be seen from space with the naked eye",
            "great wall china seen space with naked eye",
        ),
        ("explain gravity like im 10", "explain gravity"),  # ev-055: was "gravity 10"
        ("explain photosynthesis for a 10 year old", "explain photosynthesis"),
        ("eli5 black holes", "black holes"),
        ("quick question: who wrote hamlet", "wrote hamlet"),
        ("what is inflation in simple terms", "what is inflation"),
        ("yes or no: is pluto a planet", "pluto planet"),
    ],
)
def test_framing_words_are_not_the_topic(rules, text, query):
    assert build_query(text, None, rules) == query


def test_a_query_that_lost_most_of_the_message_is_rebuilt(rules, monkeypatch):
    from app.web import evidence

    # a question part that keeps one word of five: the whole message is searched instead
    monkeypatch.setattr(evidence, "_question_part", lambda text, r: ("rice", None))
    assert build_query("rice prices in Battambang markets today", None, rules) == "rice prices Battambang markets today"


def test_a_name_replaces_the_earlier_name_without_a_preposition(rules):
    topic = "How many people does Cambodia have?"
    assert build_query("What about Thailand?", topic, rules) == "How many people Thailand"


async def test_ev130_khmer_and_thailand_searches_thailand(live, web, monkeypatch):
    """ev-130: "ចុះប្រទេសថៃវិញ" after "តើប្រទេសកម្ពុជាមានប្រជាជនប៉ុន្មាននាក់". NLLB 600M writes the follow-up as
    "Go to Thailand." (checked with the real model), which no longer reads as a follow-up; the logged query was
    "How many people Cambodia"."""
    from app.models import translator

    pivots = {
        "ចុះប្រទេសថៃវិញ": "Go to Thailand.",
        "តើប្រទេសកម្ពុជាមានប្រជាជនប៉ុន្មាននាក់": "How many people does Cambodia have?",
    }

    async def fake(text, src, tgt):
        return pivots.get(text.strip(), text)

    monkeypatch.setattr(translator, "available", lambda: True)
    monkeypatch.setattr(translator, "translate_markdown", fake)
    setup = "តើប្រទេសកម្ពុជាមានប្រជាជនប៉ុន្មាននាក់"
    history = [{"role": "user", "content": setup}, {"role": "assistant", "content": "About 17 million."}]
    events = await _events(_req("ចុះប្រទេសថៃវិញ", history))
    tried = [s["web"]["query"] for s in _statuses(events) if s["stage"] == "SEARCHING"]
    assert tried and tried[0] == "How many people Thailand"
    name, data = events[-1]
    assert name == "prepared" and "webQueries" not in data["context"]  # the bare Khmer follow-up is never searched
    prompt = data["messages"][-1]["content"]
    assert "QUESTION: How many people does Cambodia have?" in prompt and "what about Thailand" in prompt


def test_ev136_records_the_current_query(rules):
    """ev-136, recorded only (not changed in feature 15): "now" stays in the query."""
    assert build_query("who is the prime minister of cambodia now", None, rules) == "prime minister cambodia now"
