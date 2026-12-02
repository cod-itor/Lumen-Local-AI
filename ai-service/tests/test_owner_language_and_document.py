# ruff: noqa: F811 — the fixtures imported from test_features / test_web_default are used as parameters
"""The owner's chat on 2026-12-02 (HOST llama3.2): "what is java programming" → "in khmer" → "make me a document that
contain all of the information that are in there" → "create me a document".

A. "in khmer" (and the other language-only requests) translates the earlier answer by code: no model call, content
   Khmer, originalContent English, sources kept. "in English" returns the English text.
B. finalize: a model that is not Khmer-native and wrote Khmer itself is asked once more, then the turn fails; that
   Khmer never reaches the person.
C. The language of the next turn follows the person's own message: one "in khmer" does not switch the chat.
D. "create me a document" and the like put the earlier answer into a page (event page CREATE with fromMessage); with
   nothing before it a fixed question back. Fakes only: no model, no network, no database."""

from __future__ import annotations

import pytest

from app.harness import finalize as F
from tests.test_features import _events, isolated, live, rembg_home, up  # noqa: F401
from tests.test_web_default import _req, web  # noqa: F401

QUESTION = "what is java programming"
ANSWER = (
    "Java is a high-level, object-oriented programming language [1]. It was released in the 1990s.\n\n"
    "## Why it matters\n\n- **Portable:** compiled Java runs on any JVM [1]."
)
HISTORY = [{"role": "user", "content": QUESTION}, {"role": "assistant", "content": ANSWER}]
SOURCES = [{"n": 1, "kind": "WEB", "title": "Java (programming language)", "url": "https://en.wikipedia.org/wiki/Java",
            "chunkId": None, "snippet": "Java is a high-level language.", "score": 0.6}]  # fmt: skip
PREV = {"messageId": "m-java", "status": "COMPLETE", "finishReason": "STOP", "truncated": False, "sources": SOURCES}
KM_ANSWER = "ចាវ៉ាគឺជាភាសាសរសេរកម្មវិធីកម្រិតខ្ពស់ [1]។"
GARBLED = "ការបង្ហាញចំពោះ គេលេសិកយ៍ អាចត្រូវបានផ្តល់ដោយទីបំផុតនៅជាពិសេសក្នុងសមភាពរួមគ្នា ឬជាអ្នកបញ្ចូលគ្នា។"
AUTO = {"mode": "AUTO", "canCreate": True}


@pytest.fixture
def nllb(monkeypatch):
    """A fake translator that records what it was asked; the model is never called on these paths."""
    from app.models import translator

    calls: list = []

    async def fake(text, src, tgt):
        calls.append((src, tgt, text))
        return KM_ANSWER if tgt == "KM" else "Java is a high-level programming language [1]."

    monkeypatch.setattr(translator, "available", lambda: True)
    monkeypatch.setattr(translator, "translate_markdown", fake)
    return calls


def _r(content: str, history=HISTORY, prev=PREV, pages=None, profile=None) -> dict:
    req = _req(content, history, profile=profile)
    req["previousAnswer"] = prev
    if pages is not None:
        req["pages"] = pages
    return req


# ---------------------------------------------------------------- A: the earlier answer translated by code


@pytest.mark.parametrize("msg", ["in khmer", "In Khmer", "ជាភាសាខ្មែរ", "translate it to Khmer", "in khmer please"])
async def test_in_khmer_translates_the_earlier_answer(live, web, nllb, msg):
    events = await _events(_r(msg))
    name, data = events[-1]
    assert name == "answer" and not any(n == "prepared" for n, _ in events)  # no model call
    assert data["content"] == KM_ANSWER and data["originalContent"] == ANSWER
    assert data["sources"] == SOURCES and data["fromMessageId"] == "m-java"
    assert nllb[-1] == ("EN", "KM", ANSWER) and web["searched"] == 0  # (a Khmer message is pivoted first)
    ctx = data["context"]
    assert ctx["outputLanguage"] == "KM" and ctx["pipeline"] == "WEB" and ctx["sources"] == SOURCES


async def test_in_khmer_without_translation_installed_gives_the_fixed_note(live, web, monkeypatch):
    from app import features
    from app.models import translator

    monkeypatch.setattr(translator, "available", lambda: False)
    name, data = (await _events(_r("in khmer")))[-1]
    assert name == "answer" and data["content"] == features.translation_note("answer")
    assert data["originalContent"] is None and data["sources"] == []


async def test_in_english_on_a_khmer_answer_with_an_english_original_returns_it(live, web, nllb):
    # history carries the English original of a translated answer (backend: originalContent else content)
    history = [{"role": "user", "content": QUESTION}, {"role": "assistant", "content": ANSWER}]
    name, data = (await _events(_r("in English", history)))[-1]
    assert name == "answer" and data["content"] == ANSWER and data["originalContent"] is None and nllb == []


async def test_in_english_on_a_khmer_only_answer_is_translated_by_code(live, web, nllb):
    history = [{"role": "user", "content": "តើចាវ៉ាជាអ្វី?"}, {"role": "assistant", "content": KM_ANSWER}]
    name, data = (await _events(_r("in English", history)))[-1]
    assert name == "answer" and nllb[-1] == ("KM", "EN", KM_ANSWER) and data["content"].startswith("Java")


async def test_a_khmer_native_model_still_writes_khmer_itself(live, web, nllb):
    from tests.test_pages import _profile

    profile = {**_profile(), "khmerNative": True}
    name, data = (await _events(_r("in khmer", profile=profile)))[-1]
    assert name == "prepared" and nllb == []


async def test_a_question_with_in_khmer_is_a_new_question(live, web, nllb):
    name, data = (await _events(_r("what is python in khmer")))[-1]
    assert name == "prepared" and data["context"]["outputLanguage"] == "KM"
    assert "khmer" not in data["messages"][-1]["content"].casefold()  # the model is asked in English only


async def test_a_language_word_without_an_earlier_answer_never_calls_nllb(live, web, nllb):
    name, _ = (await _events(_r("in khmer", history=[], prev=None)))[-1]
    assert name == "prepared" and nllb == []


# ---------------------------------------------------------------- B: model Khmer never shown


def _fin(content: str, *, attempt: int = 1, answer_language: str = "English", output: str = "KM") -> dict:
    return {
        "task": "MESSAGE",
        "attempt": attempt,
        "user": {"guardProfile": "STANDARD"},
        "context": {"pipeline": "CHAT", "answerLanguage": answer_language, "outputLanguage": output, "sources": []},
        "output": {"content": content, "finishReason": "STOP"},
    }


async def test_model_khmer_is_asked_once_more_in_english(rules):
    res = await F.finalize(_fin(GARBLED))
    assert res["status"] == "SCHEMA_INVALID" and res["attemptsLeft"] == 1 and res["content"] == ""
    assert "English only" in res["repairMessages"][-1]["content"]
    again = await F.finalize(_fin(GARBLED, attempt=2))
    assert again["status"] == "EMPTY" and again["attemptsLeft"] == 0 and again["content"] == ""


async def test_model_khmer_in_an_english_turn_is_also_caught(rules):
    res = await F.finalize(_fin(GARBLED, output="EN"))
    assert res["status"] == "SCHEMA_INVALID"


async def test_a_khmer_native_answer_and_a_quoted_khmer_word_pass(rules, monkeypatch):
    from app.models import translator

    monkeypatch.setattr(translator, "available", lambda: False)
    native = await F.finalize(_fin(KM_ANSWER, answer_language="Khmer"))
    assert native["status"] == "COMPLETED"
    quoted = await F.finalize(_fin('"Hello" in Khmer is "សួស្តី" (suostei).', output="EN"))
    assert quoted["status"] == "COMPLETED"


# ---------------------------------------------------------------- C: the next turn's language


async def test_an_english_message_after_in_khmer_is_answered_in_english(live, web, nllb):
    history = [
        *HISTORY,
        {"role": "user", "content": "in khmer"},
        {"role": "assistant", "content": ANSWER},  # the translated answer's English original
    ]
    for msg in ["what is python", "make me a quiz question about it"]:
        name, data = (await _events(_r(msg, history)))[-1]
        assert data["context"]["outputLanguage"] == "EN", msg


async def test_shorter_after_a_khmer_question_stays_khmer(live, web, nllb):
    history = [{"role": "user", "content": "តើចាវ៉ាជាអ្វី?"}, {"role": "assistant", "content": ANSWER}]
    name, data = (await _events(_r("make it shorter", history)))[-1]
    assert name == "prepared" and data["context"]["outputLanguage"] == "KM"


# ---------------------------------------------------------------- D: the earlier answer as a page


@pytest.mark.parametrize(
    "msg",
    [
        "make me a document that contain all of the information that are in there",
        "create me a document",
        "put this in a document",
        "put this in a doc",
        "put this in a file",
        "put this in a page",
        "turn this into a document",
        "ដាក់វាចូលក្នុងឯកសារ",
        "បង្កើតឯកសារមួយឲ្យខ្ញុំ",
    ],
)
async def test_a_document_of_the_earlier_answer(live, web, nllb, msg):
    events = await _events(_r(msg, pages=AUTO))
    name, data = events[-1]
    assert name == "page" and not any(n == "prepared" for n, _ in events)
    assert data["action"] == "CREATE" and "plan" not in data
    if "all of the information" in msg:  # the whole chat (fromChat): the backend puts every answer in the page
        assert data["fromChat"] == {"title": "What is java programming"} and "fromMessage" not in data
        return
    assert data["fromMessage"] == {"messageId": "m-java", "title": "What is java programming"}
    assert data["content"].startswith("I've put this answer into a page") or "ទំព័រ" in data["content"]


async def test_create_a_document_with_nothing_before_it_asks_what_about(live, web, nllb):
    name, data = (await _events(_r("create me a document", history=[], prev=None, pages=AUTO)))[-1]
    assert name == "answer" and data["content"].startswith("What should the document be about?")
    assert data["sources"] == []


async def test_a_document_with_its_own_topic_is_written_as_before(live, web, nllb):
    name, data = (await _events(_r("make me a document about rice farming in Cambodia", pages=AUTO)))[-1]
    assert name == "page" and "plan" in data and "fromMessage" not in data
    assert "rice farming" in data["plan"]["topic"].casefold()


async def test_the_final_failure_carries_the_wrong_language_notice(rules):
    en = await F.finalize(_fin(GARBLED, attempt=2, output="EN"))
    assert en["notice"] == "The model answered in the wrong language. Try again or pick another model."
    km = await F.finalize(_fin(GARBLED, attempt=2, output="KM"))
    assert km["notice"] and km["notice"] != en["notice"]
    first = await F.finalize(_fin(GARBLED))
    assert first["notice"] is None  # a repair is still coming
