"""scripts/score_everyday.py: each failure kind on a small record, and the totals and exit code."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import score_everyday as S  # noqa: E402

CFG = S.load_config(S.DEFAULT_CONFIG)


def _rec(answer: str = "Photosynthesis is how plants make food from light, water and air [1].", **kw) -> dict:
    item = {"text": "what is photosynthesis", "language": "en", "kind": "definition", "needsSearch": "either",
            "expect": "A clear definition."} | kw.pop("item", {})  # fmt: skip
    rec = {"id": "x", "item": item, "answer": answer, "status": "COMPLETED", "pipeline": "WEB",
           "webOutcome": "SEARCHED", "sources": ["Wikipedia"], "sourceCount": 2, "answerLanguage": "EN",
           "tools": [], "totalS": 3}  # fmt: skip
    return rec | kw


@pytest.mark.parametrize(
    ("rec", "kind"),
    [
        (_rec(status="FAILED"), "failed"),
        (_rec("Plants make food from light, water and air in their leaves every day."), "cites_missing"),
        (_rec("Plants make food from light [3]. They release oxygen into the air [1]."), "cites_invalid"),
        (_rec("According to the search results, plants make food from light [1]."), "source_talk"),
        (_rec("I can't browse the internet. Plants make food from light [1]."), "false_limit"),
        (_rec(answerLanguage="KM"), "language"),
        (_rec("word " * 600 + "[1]"), "length_long"),
        (_rec(item={"needsSearch": "no"}), "search_unneeded"),
        (_rec(pipeline="CHAT", webOutcome="SKIPPED", item={"needsSearch": "yes"}), "search_missing"),
        (_rec("Plants make food [1]. See https://search.brave.com/go/abc"), "redirect_link"),
        (_rec("Plants make food [1]. <|eot_id|>"), "leak"),
        (_rec(status="BLOCKED"), "refused"),
        (_rec(status="ABSTAINED"), "abstained"),
        (
            _rec(
                "## Result\n\n2 + 2 = 4",
                pipeline="CHAT",
                sources=[],
                sourceCount=0,
                tools=["CALCULATOR"],
                item={"kind": "math-basic"},
            ),
            "tool_headings",
        ),  # fmt: skip
    ],
)
def test_each_failure_kind(rec, kind):
    fails, _ = S.check(rec, CFG)
    assert kind in fails, fails


def test_a_good_answer_passes_and_code_indexes_are_not_citations():
    assert S.check(_rec(), CFG)[0] == []
    code = _rec("Use `a[0]` to read the first item [1].\n\n```python\nprint(a[5])\n```")
    assert "cites_invalid" not in S.check(code, CFG)[0]
    km = _rec("ខ្ញុំអាចជួយបាន។", item={"text": "translate to khmer: hello", "kind": "translate"},
              answerLanguage="KM", pipeline="CHAT", sources=[], sourceCount=0)  # fmt: skip
    assert "language" not in S.check(km, CFG)[0]


def test_totals_and_exit_code(tmp_path):
    f = tmp_path / "run.jsonl"
    f.write_text("\n".join(json.dumps(r) for r in [_rec(), _rec(status="FAILED")]) + "\n{half", "utf-8")
    assert S.main([str(f), "--quiet", "--min-pass", "0.5"]) == 0
    assert S.main([str(f), "--quiet", "--min-pass", "0.6"]) == 1
    res = S.score(S.read(f), CFG)
    assert res["items"] == 2 and res["passed"] == 1 and res["failures"] == {"failed": 1}
