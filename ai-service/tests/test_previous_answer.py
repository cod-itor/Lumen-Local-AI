# ruff: noqa: F811 — the fixtures imported from test_features / test_web_default are used as parameters
"""previousAnswer (app/harness/previous_answer.py): a rewrite chip keeps the earlier answer's sources (same [n],
the sources event again, grounding against them in finalize); "continue" on a cut-off answer sends the tail of the
earlier answer and asks only for the rest. Fakes only: no model, no network, no database."""

from __future__ import annotations

import asyncio

import pytest

from app.harness import previous_answer as P
from tests.test_features import _events, isolated, live, rembg_home, up  # noqa: F401
from tests.test_web_default import _last, _req, web  # noqa: F401

QUESTION = "Who built Angkor Wat and when?"
ANSWER = "King Suryavarman II built Angkor Wat in the 12th century [1]. It took about 30 years [2]."
HISTORY = [{"role": "user", "content": QUESTION}, {"role": "assistant", "content": ANSWER}]
SOURCES = [
    {"n": 1, "kind": "WEB", "title": "Angkor Wat - Wikipedia", "url": "https://en.wikipedia.org/wiki/Angkor_Wat",
     "chunkId": "11111111-1111-1111-1111-111111111111", "snippet": "Angkor Wat was built by Suryavarman II.",
     "score": 0.8},
    {"n": 2, "kind": "WEB", "title": "Temple history", "url": "https://example.org/t", "chunkId": None,
     "snippet": "Building took about 30 years.", "score": 0.7},
]  # fmt: skip
CHUNK = "Angkor Wat was built in the early 12th century by King Suryavarman II as his state temple."


def _prev(**kw) -> dict:
    return {"messageId": "m1", "status": "COMPLETE", "finishReason": "STOP", "truncated": False, "sources": SOURCES,
            **kw}  # fmt: skip


@pytest.fixture
def chunks(monkeypatch):
    seen: dict = {}

    async def fake(ids, user_id):
        seen["ids"] = ids
        return {SOURCES[0]["chunkId"]: (CHUNK, None, "EN", False)}

    monkeypatch.setattr(P, "chunk_texts", fake)
    return seen


def _with_prev(phrase: str, prev: dict | None, history=HISTORY) -> dict:
    req = _req(phrase, history)
    req["previousAnswer"] = prev
    return req


# "in khmer" / "in english" were here: since the owner's report (2026-12-02) they are translated by code with no
# model call (tests/test_owner_language_and_document.py)
@pytest.mark.parametrize("phrase", ["make it shorter", "make it simpler", "put it in a table"])
async def test_rewrite_keeps_the_sources(live, web, chunks, phrase):
    events = await _events(_with_prev(phrase, _prev()))
    ctx = _last(events)
    assert web["searched"] == 0
    assert ctx["pipeline"] == "WEB" and ctx.get("reusedSources") is True
    sent = [d for n, d in events if n == "sources"]
    assert len(sent) == 1 and [s["n"] for s in sent[0]] == [1, 2]
    assert sent[0][0]["text"] == CHUNK and sent[0][1]["text"] == "Building took about 30 years."  # snippet fallback
    prompt = "\n".join(m["content"] for m in events[-1][1]["messages"])
    assert "<<<SOURCE 1 | Angkor Wat - Wikipedia>>>" in prompt and "<<<SOURCE 2 | Temple history>>>" in prompt
    assert "cite them with the same [n]" in prompt
    assert chunks["ids"] == [SOURCES[0]["chunkId"]]


async def test_doc_sources_give_the_rag_pipeline(live, web, chunks):
    doc = [{**SOURCES[0], "kind": "DOC", "documentId": "d1", "page": 3, "url": None, "title": "notes.pdf"}]
    events = await _events(_with_prev("make it shorter", _prev(sources=doc)))
    ctx = _last(events)
    assert ctx["pipeline"] == "RAG"
    assert "<<<SOURCE 1 | notes.pdf | page 3>>>" in "\n".join(m["content"] for m in events[-1][1]["messages"])


@pytest.mark.parametrize(
    "prev",
    [None, _prev(sources=[]), _prev(status="ABSTAINED"), _prev(status="BLOCKED")],
)
async def test_no_reuse_without_usable_sources(live, web, chunks, prev):
    ctx = _last(await _events(_with_prev("make it shorter", prev)))
    assert ctx["pipeline"] == "CHAT" and not ctx.get("reusedSources") and ctx["sources"] == []


async def test_a_new_question_does_not_reuse(live, web, chunks):
    ctx = _last(await _events(_with_prev("What is the capital of France?", _prev())))
    assert not ctx.get("reusedSources")


async def test_missing_field_changes_nothing(live, web, chunks):
    req = _req("make it shorter", HISTORY)
    assert "previousAnswer" not in req
    assert _last(await _events(req))["pipeline"] == "CHAT"


# ---------------------------------------------------------------- continue


LONG = "Angkor Wat is the largest religious monument in the world. " * 30 + "Its towers represent Mount"


async def test_continue_a_cut_off_answer(live, web, chunks):
    history = [{"role": "user", "content": QUESTION}, {"role": "assistant", "content": LONG}]
    prev = _prev(finishReason="LENGTH", truncated=True, sources=[])
    data = (await _events(_with_prev("continue", prev, history)))[-1][1]
    last = data["messages"][-1]["content"]
    assert last.split("USER MESSAGE:\n", 1)[-1].startswith(QUESTION)  # after the CONVERSATION SO FAR block
    assert "Your earlier answer was cut off" in last and last.count("Its towers represent Mount") == 1
    assert "Write only the rest" in last
    tail = last.split('"')[1]
    assert len(tail) <= 600 and LONG.endswith(tail)
    assert web["searched"] == 0


async def test_continue_keeps_sources_too(live, web, chunks):
    history = [{"role": "user", "content": QUESTION}, {"role": "assistant", "content": LONG}]
    ctx = _last(await _events(_with_prev("continue", _prev(status="STOPPED", finishReason="ABORTED"), history)))
    assert ctx.get("reusedSources") is True


async def test_continue_on_a_finished_answer_asks_again(live, web, chunks):
    data = (await _events(_with_prev("continue", _prev(sources=[]))))[-1][1]
    last = data["messages"][-1]["content"]
    assert last.split("USER MESSAGE:\n", 1)[-1] == f"{QUESTION}\n\n(Follow-up from the user: continue)"


def test_tail_starts_at_a_word(rules):
    t = P.tail("word " * 300, rules)
    assert not t.startswith("ord") and len(t) <= 600
    assert P.tail("short answer", rules) == "short answer"
    assert P.asks_to_continue("Continue", rules) and P.asks_to_continue("បន្ត", rules)
    assert not P.asks_to_continue("continue the story about a dragon", rules)


# ---------------------------------------------------------------- finalize grounds the rewrite


def test_rewrite_is_grounded_against_the_reused_sources(monkeypatch):
    from app.harness.finalize import finalize

    async def no_embeddings(ids):
        return {}

    monkeypatch.setattr("app.rag.retrieval.chunk_embeddings", no_embeddings)
    srcs = [{**SOURCES[0], "text": CHUNK}, {**SOURCES[1], "text": "Building took about 30 years."}]
    req = {
        "task": "MESSAGE",
        "attempt": 1,
        "user": {"guardProfile": "STANDARD", "outputLanguage": "EN"},
        "provider": {"kind": "HOST"},
        "context": {
            "pipeline": "WEB",
            "modelInput": "make it shorter",
            "outputLanguage": "EN",
            "answerFormat": {},
            "sources": srcs,
            "tools": [],
            "reusedSources": True,
        },  # fmt: skip
        "output": {"content": "Suryavarman II built Angkor Wat in the 12th century [1].", "finishReason": "STOP"},
    }
    res = asyncio.run(finalize(req))
    assert res["status"] == "COMPLETED"
    g = res["grounding"]
    assert g["level"] in ("GROUNDED", "PARTIAL") and g["supportedRatio"] > 0
    assert "[1]" in res["content"]
