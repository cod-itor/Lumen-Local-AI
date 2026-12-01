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
    events = await _events(_req(turns[-1], history))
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
