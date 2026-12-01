"""Model Test suite clock: every case runs with the suite's fixed date, whatever the real date is."""

from __future__ import annotations

from pathlib import Path

from app.harness.finalize import finalize
from app.harness.prepare import prepare
from app.harness.profiles import resolve_profile
from app.rules.loader import _suite_clock


def _req(rules, case_id: str, now: str) -> dict:
    return {
        "turnId": f"eval-{case_id}",
        "task": "EVAL_CASE",
        "attempt": 1,
        "user": {"id": "00000000-0000-0000-0000-000000000000", "timezone": "Europe/London", "now": now},
        "provider": {"kind": "HOST", "model": "llama3.2", "profile": resolve_profile(rules.models, "HOST", "llama3.2")},
        "taskInput": {"suite": "core", "caseId": case_id},
    }


async def _prepared(req: dict) -> dict:
    async for name, data in prepare(req):
        if name == "prepared":
            return data
    raise AssertionError("no prepared event")


def test_core_suite_has_a_clock(rules):
    assert rules.suites["core"].clock == {"now": "2026-11-18T03:00:00Z", "timezone": "Asia/Phnom_Penh"}


async def test_prompt_and_tool_use_the_suite_clock_on_any_day(rules):
    texts = []
    for now in ("2026-12-01T03:00:00Z", "2027-06-30T22:00:00Z"):
        data = await _prepared(_req(rules, "tool-weekday", now))
        system = data["messages"][0]["content"]
        assert "Today is 18 November 2026 (Wednesday)" in system and "Asia/Phnom_Penh" in system
        assert any("Wednesday" in str(t) for t in data["context"]["tools"])
        texts.append(data["messages"])
    assert texts[0] == texts[1]


async def test_grading_uses_the_suite_clock(rules):
    req = _req(rules, "tool-weekday", "2026-12-01T03:00:00Z")  # a Tuesday
    data = await _prepared(req)
    out = {"content": "Today is Wednesday.", "finishReason": "STOP", "stats": None}
    res = await finalize({**req, "context": data["context"], "output": out})
    assert res["evalResult"]["passed"] is True


def test_a_bad_clock_is_a_rules_error():
    errors: list[str] = []
    where = str(Path("evals/suites/x.yaml"))
    assert _suite_clock(None, where, errors) is None and errors == []
    assert _suite_clock({"now": "2026-11-18T03:00:00"}, where, errors) is None  # no offset
    assert _suite_clock({"now": "2026-11-18T03:00:00Z", "timezone": "Mars/Base"}, where, errors) is None
    assert _suite_clock({"timezone": "UTC"}, where, errors) is None
    assert len(errors) == 3
    assert _suite_clock({"now": "2026-11-18T03:00:00+07:00"}, where, errors) == {
        "now": "2026-11-18T03:00:00+07:00",
        "timezone": "Asia/Phnom_Penh",
    }
