# ruff: noqa: F811 — the fixtures imported from test_features / test_web_default are used as parameters
"""Feature 05: the one-tap follow-up chips (frontend/src/lib/followups.ts) send fixed English phrases. With an
earlier answer in the chat, each must take the follow-up path on that answer: no web search of its own (only "tell
me more" searches the earlier question again), the earlier answer in the prompt, and the language switch for
"in khmer" / "in english". Fakes only: no model, no network."""

from __future__ import annotations

import pytest

from tests.test_features import _events, isolated, live, rembg_home, up  # noqa: F401
from tests.test_web_default import _last, _req, web  # noqa: F401

QUESTION = "Who built Angkor Wat and when?"
ANSWER = "King Suryavarman II built Angkor Wat in the 12th century [1]. It took about 30 years [1]."
HISTORY = [{"role": "user", "content": QUESTION}, {"role": "assistant", "content": ANSWER}]

# the phrases of frontend/src/lib/followups.ts (PHRASES), and the route each must take
REWRITE = ["make it shorter", "make it simpler", "put it in a table"]  # the user's words, the earlier answer above
FOLLOW_UP = ["continue"]  # the earlier question asked again with the follow-up note
# "in khmer" / "in english" used to be FOLLOW_UP and sent "(Follow-up from the user: in khmer)" to the model, which made
# llama3.2 write Khmer itself (owner, 2026-12-02). They now translate the earlier answer by code, no model call.
LANGUAGE = ["in khmer", "in english"]
CHIPS = [*REWRITE, *FOLLOW_UP, "tell me more"]


def _prompt(data: dict) -> list[str]:
    return [m["content"] for m in data["messages"]]


@pytest.mark.parametrize("phrase", CHIPS)
async def test_chip_answers_from_the_earlier_answer(live, web, phrase):
    events = await _events(_req(phrase, HISTORY))
    name, data = events[-1]
    assert name == "prepared", events[-1]
    msgs = _prompt(data)
    # the earlier answer is in the prompt, as the assistant turn just before the new message
    assert any("King Suryavarman II built Angkor Wat" in m for m in msgs[:-1])
    ctx = data["context"]
    if phrase == "tell me more":  # searches the earlier question, never the words "tell me more"
        assert web["searched"] == 1 and "Angkor Wat" in web["query"] and "more" not in web["query"]
        assert ctx["pipeline"] == "WEB"
    else:
        assert web["searched"] == 0 and ctx["webOutcome"] == "SKIPPED" and ctx["pipeline"] == "CHAT"


@pytest.mark.parametrize("phrase", REWRITE)
async def test_rewrites_send_the_request_itself(live, web, phrase):
    data = (await _events(_req(phrase, HISTORY)))[-1][1]
    last = _prompt(data)[-1]
    if data["context"].get("rewrite"):  # shorter / simpler: the earlier answer in full is the text to rewrite
        assert last.startswith("Rewrite your earlier answer below.") and "King Suryavarman II built Angkor Wat" in last
    else:
        assert last.startswith(phrase)


async def test_table_chip_adds_the_required_format(live, web):
    data = (await _events(_req("put it in a table", HISTORY)))[-1][1]
    assert "(Required format: a Markdown table.)" in _prompt(data)[-1]


@pytest.mark.parametrize("phrase", FOLLOW_UP)
async def test_follow_ups_ask_the_earlier_question_again(live, web, phrase):
    data = (await _events(_req(phrase, HISTORY)))[-1][1]
    last = _prompt(data)[-1]
    assert last.startswith("CONVERSATION SO FAR") and f"- Topic: {QUESTION}" in last  # chatState, then the message
    assert last.split("USER MESSAGE:\n", 1)[-1] == f"{QUESTION}\n\n(Follow-up from the user: {phrase})"


@pytest.mark.parametrize(("phrase", "lang"), [("in khmer", "KM"), ("in english", "EN"), ("make it shorter", "EN")])
async def test_language_switch(live, web, monkeypatch, phrase, lang):
    from app.models import translator

    async def fake(text, src, tgt):
        return f"[{tgt}] {text}"

    monkeypatch.setattr(translator, "available", lambda: True)
    monkeypatch.setattr(translator, "translate_markdown", fake)
    name, data = (await _events(_req(phrase, HISTORY)))[-1]
    assert name == ("answer" if phrase in LANGUAGE else "prepared")
    assert data["context"]["outputLanguage"] == lang and web["searched"] == 0


@pytest.mark.parametrize("phrase", ["make it shorter", "make it simpler", "put it in a table", "tell me more"])
async def test_a_khmer_chat_stays_in_khmer(live, web, phrase):
    """After a Khmer question, a chip (sent in English) still answers in Khmer."""
    history = [
        {"role": "user", "content": "តើនរណាជាអ្នកសាងសង់អង្គរវត្ត?"},
        {"role": "assistant", "content": "ព្រះបាទសូរ្យវរ្ម័នទី២ បានសាងសង់អង្គរវត្តនៅសតវត្សទី១២។"},
    ]
    ctx = _last(await _events(_req(phrase, history)))
    assert ctx["outputLanguage"] == "KM"
    if phrase != "tell me more":
        assert web["searched"] == 0


async def test_chips_without_an_earlier_answer_never_search(live, web):
    """A chip can only be tapped under an answer; without one the phrase still does not start a search."""
    for phrase in [*REWRITE, "continue"]:
        events = await _events(_req(phrase, []))
        if events[-1][0] == "answer":  # nothing to continue: the fixed "What would you like to know more about?"
            assert events[-1][1]["context"]["conversation"] == {"action": "ASK_TOPIC"}, phrase
            continue
        assert _last(events)["webOutcome"] == "SKIPPED"
    assert web["searched"] == 0
