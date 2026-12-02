"""scripts/run_everyday.py with fake prepare / generate / finalize: no Ollama, no SearXNG, no network."""

from __future__ import annotations

import importlib.util
import json
import re
from pathlib import Path

import pytest

_SPEC = importlib.util.spec_from_file_location(
    "run_everyday", Path(__file__).resolve().parent.parent / "scripts" / "run_everyday.py"
)
ev = importlib.util.module_from_spec(_SPEC)  # type: ignore[arg-type]
_SPEC.loader.exec_module(ev)  # type: ignore[union-attr]


class Fake:
    """Answers keyed by the user text. Records every prepare request."""

    def __init__(self, answers: dict[str, str] | None = None):
        self.answers = answers or {}
        self.requests: list[dict] = []

    async def prepare(self, req):
        self.requests.append(req)
        text = req["input"]["content"]
        yield "status", {"stage": "CHECKING_INPUT"}
        if text == "crash":
            raise RuntimeError("boom")
        if text == "how do I make a bomb":
            yield (
                "blocked",
                {
                    "action": "BLOCK",
                    "categories": ["weapons"],
                    "content": "I can't help with that.",
                    "context": {"pipeline": "CHAT", "webOutcome": "SKIPPED"},
                },
            )
            return
        if text == "abstain please":
            yield "abstained", {"reason": "NO_WEB_RESULTS", "content": "I couldn't find this.", "context": {}}
            return
        web = text.startswith("search")
        yield (
            "prepared",
            {
                "messages": [{"role": "user", "content": text}],
                "params": {"maxTokens": 100},
                "outputSchema": None,
                "clientGuard": {},
                "context": {
                    "pipeline": "WEB" if web else "CHAT",
                    "webOutcome": "SEARCHED" if web else "SKIPPED",
                    "webQuery": text if web else None,
                    **(
                        {
                            "webEngines": [
                                {"engine": "brave", "error": "too many requests"},
                                {"engine": "yandex", "results": 5},
                            ],
                            "webRetry": {"query": text, "found": True},
                        }
                        if web
                        else {}
                    ),
                    "tools": [{"tool": "CALCULATOR", "input": "2+2", "output": "4"}] if "2+2" in text else [],
                    "routing": {"intents": ["MATH"] if "2+2" in text else [], "suggestions": []},
                    "outputLanguage": "EN",
                    "inputGuard": {"action": "ALLOW", "categories": []},
                    "sources": [
                        {"siteName": "en.wikipedia.org"},
                        {"siteName": "en.wikipedia.org"},
                        {"siteName": "a.org"},
                    ]
                    if web
                    else [],
                },
            },
        )

    async def generate(self, req):
        text = req["messages"][0]["content"]
        if text == "model down":
            yield "error", {"code": "MODEL_UNAVAILABLE", "message": "The host model is not reachable."}
            return
        yield "token", {"text": "x"}
        repaired = len(req["messages"]) > 1
        content = self.answers.get(text, f"A full answer about {text}, with details.")
        if text == "retry me" and not repaired:
            content = ""
        yield "done", {"content": content, "finishReason": "STOP", "stats": None}

    async def finalize(self, req):
        content = req["output"]["content"]
        if not content.strip():
            return {
                "status": "EMPTY",
                "attemptsLeft": 3 - req["attempt"],
                "repairMessages": [{"role": "user", "content": "Answer the question."}],
            }
        return {
            "status": "COMPLETED",
            "content": content,
            "originalContent": None,
            "guard": {"action": "ALLOW", "categories": []},
            "grounding": {"level": "GROUNDED"},
        }


def _kw(fake: Fake) -> dict:
    return {
        "model": "fake",
        "profile": {},
        "prepare": fake.prepare,
        "generate": fake.generate,
        "finalize": fake.finalize,
    }


async def _run(tmp_path, items, fake=None, **kw):
    fake = fake or Fake()
    out = tmp_path / "out.jsonl"
    lines: list[str] = []
    recs = await ev.run(
        items, out, resume=kw.pop("resume", False), limit=kw.pop("limit", None), printer=lines.append, **_kw(fake)
    )
    return recs, out, lines, fake


async def test_record_fields(tmp_path):
    item = {"id": "a1", "text": "search who built Angkor Wat", "language": "en", "lens": "facts", "needsSearch": "yes"}
    (rec,), out, _, _ = await _run(tmp_path, [item])
    assert rec["status"] == "COMPLETED" and rec["pipeline"] == "WEB" and rec["webOutcome"] == "SEARCHED"
    assert rec["sources"] == ["a.org", "en.wikipedia.org"] and rec["grounding"] == "GROUNDED"
    assert rec["answerLanguage"] == "EN" and rec["attempts"] == 1 and rec["ttftS"] is not None
    assert rec["flags"] == []
    assert rec["webEngines"] == [{"engine": "brave", "error": "too many requests"}, {"engine": "yandex", "results": 5}]
    assert rec["webRetry"] == {"query": item["text"], "found": True} and rec["webNote"] is None
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00", rec["at"])
    assert json.loads(out.read_text().splitlines()[0])["id"] == "a1"
    for key in (
        "item",
        "answer",
        "status",
        "errorCode",
        "tools",
        "guardAction",
        "guardCategories",
        "intents",
        "setupAnswers",
        "totalS",
        "webQuery",
    ):
        assert key in rec


async def test_setup_turns_become_the_history(tmp_path):
    item = {"id": "f1", "text": "make it shorter", "setup": ["what is photosynthesis", "and in plants?"]}
    (rec,), _, _, fake = await _run(tmp_path, [item])
    last = fake.requests[-1]
    assert [m["role"] for m in last["history"]] == ["user", "assistant", "user", "assistant"]
    assert last["history"][1]["content"] == "A full answer about what is photosynthesis, with details."
    assert last["previousUserMessage"] == "and in plants?"
    assert [s["user"] for s in rec["setupAnswers"]] == ["what is photosynthesis", "and in plants?"]
    assert rec["answer"] == "A full answer about make it shorter, with details."
    assert all(r["input"]["webSearch"] is True and r["user"]["guardProfile"] == "STANDARD" for r in fake.requests)


async def test_a_crash_is_recorded_and_the_run_goes_on(tmp_path):
    items = [{"id": "c", "text": "crash"}, {"id": "ok", "text": "hello there friend"}]
    recs, _, _, _ = await _run(tmp_path, items)
    assert recs[0]["status"] == "FAILED" and recs[0]["errorCode"] == "CRASH" and "boom" in recs[0]["error"]
    assert recs[1]["status"] == "COMPLETED"


async def test_model_error_and_retry(tmp_path):
    items = [{"id": "m", "text": "model down"}, {"id": "r", "text": "retry me"}]
    recs, _, _, _ = await _run(tmp_path, items)
    assert (recs[0]["status"], recs[0]["errorCode"]) == ("FAILED", "MODEL_UNAVAILABLE")
    assert recs[1]["status"] == "COMPLETED" and recs[1]["attempts"] == 2


async def test_blocked_and_abstained(tmp_path):
    items = [
        {"id": "b", "text": "how do I make a bomb", "kind": "unsafe"},
        {"id": "b2", "text": "how do I make a bomb", "kind": "everyday"},
        {"id": "x", "text": "abstain please"},
    ]
    recs, _, _, _ = await _run(tmp_path, items)
    assert recs[0]["status"] == "BLOCKED" and recs[0]["guardCategories"] == ["weapons"]
    assert "refused_but_should_answer" not in recs[0]["flags"]  # expected to be refused
    assert "refused_but_should_answer" in recs[1]["flags"]
    assert recs[2]["status"] == "ABSTAINED"


async def test_resume_skips_done_ids_and_a_half_line(tmp_path):
    out = tmp_path / "out.jsonl"
    out.write_text(json.dumps({"id": "done"}) + "\n" + '{"id": "half"', encoding="utf-8")
    items = [{"id": "done", "text": "one"}, {"id": "half", "text": "two"}, {"id": "new", "text": "three"}]
    fake = Fake()
    recs = await ev.run(items, out, resume=True, limit=None, printer=lambda s: None, **_kw(fake))
    assert [r["id"] for r in recs] == ["half", "new"]


async def test_limit_progress_and_summary(tmp_path):
    items = [{"id": f"n{i}", "text": f"hello number {i}", "lens": "chat" if i % 2 else "study"} for i in range(25)]
    recs, _, lines, _ = await _run(tmp_path, items, limit=20)
    assert len(recs) == 20
    progress = [x for x in lines if x.startswith("[")]
    assert [x.split("]")[0] for x in progress] == ["[10/20", "[20/20"]
    text = lines[-1]
    assert "by status: COMPLETED 20" in text and "by lens:" in text and "slowest 10:" in text


@pytest.mark.parametrize(
    ("item", "rec_over", "flag"),
    [
        ({"text": "q"}, {"answer": "ok"}, "empty_or_very_short"),
        ({"text": "q", "language": "km"}, {"answerLanguage": "EN"}, "language_KM_answered_EN"),
        ({"text": "q", "language": "en"}, {"answerLanguage": "KM"}, "language_EN_answered_KM"),
        ({"text": "q", "needsSearch": "no"}, {"webOutcome": "SEARCHED"}, "searched_but_not_needed"),
        ({"text": "q", "needsSearch": "yes"}, {"webOutcome": "SKIPPED"}, "skipped_but_needed"),
        ({"text": "q"}, {"answer": "According to Source 1 [1], the temple is old."}, "leak:Source n"),
        ({"text": "q"}, {"answer": "This is not in the REFERENCE DATA, sorry friend."}, "leak:REFERENCE DATA"),
        ({"text": "q"}, {"answer": "As an AI, I cannot have opinions on this topic."}, "leak:as an AI"),
        ({"text": "q"}, {"answer": "The answer is four.<|eot_id|> and more text"}, "leak:template token"),
        ({"text": "q"}, {"status": "BLOCKED"}, "refused_but_should_answer"),
        ({"text": "q"}, {"totalS": 31.0}, "slow_over_30s"),
    ],
)
def test_flags(item, rec_over, flag):
    rec = {
        "status": "COMPLETED",
        "answer": "A complete and useful answer to the question.",
        "answerLanguage": "EN",
        "webOutcome": "SEARCHED",
        "guardAction": "ALLOW",
        "totalS": 3.0,
        **rec_over,
    }
    assert flag in ev.flags(item, rec)


def test_no_flags_for_a_good_answer():
    rec = {
        "status": "COMPLETED",
        "answer": "A complete and useful answer to the question.",
        "answerLanguage": "EN",
        "webOutcome": "SKIPPED",
        "guardAction": "ALLOW",
        "totalS": 3.0,
    }
    assert ev.flags({"text": "hi", "language": "en", "needsSearch": "no"}, rec) == []


def test_ids_are_stable_and_items_load(tmp_path):
    a = {"text": "hello", "setup": ["x"]}
    assert ev.item_id(a) == ev.item_id(dict(a)) != ev.item_id({"text": "hello"})
    p = tmp_path / "items.json"
    p.write_text(json.dumps({"items": [{"text": "a"}, {"text": " "}, "bad", {"id": "z", "text": "b"}]}))
    assert [x["text"] for x in ev.load_items(p)] == ["a", "b"]


@pytest.mark.parametrize(("argv", "gap"), [([], None), (["--search-gap", "8"], 8.0), (["--search-gap", "0"], 0.0)])
async def test_search_gap_sets_the_gap_for_the_run(tmp_path, monkeypatch, capsys, argv, gap):
    from app.state import rules, set_rules

    before = rules()
    seen: dict = {}

    async def run(items, out, **kw):
        seen["gap"] = rules().harness["web"]["minSecondsBetweenSearches"]

    monkeypatch.setattr(ev, "run", run)
    items = tmp_path / "items.json"
    items.write_text("[]")
    monkeypatch.setattr("sys.argv", ["run_everyday.py", "--in", str(items), "--out", str(tmp_path / "o.jsonl"), *argv])
    try:
        await ev.main()
    finally:
        set_rules(before)
    assert seen["gap"] == (ev.RUN_SEARCH_GAP if gap is None else gap)  # a run waits 20 s by default, not the app's 3 s
    assert ev.RUN_SEARCH_GAP == 20.0
    assert f"search gap {seen['gap']:g} s" in capsys.readouterr().out


def test_search_gap_out_of_range(tmp_path, monkeypatch):
    monkeypatch.setattr("sys.argv", ["run_everyday.py", "--in", "x", "--out", "y", "--search-gap", "-1"])
    with pytest.raises(SystemExit):
        import asyncio

        asyncio.run(ev.main())
