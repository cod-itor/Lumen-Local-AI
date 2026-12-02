""" "Sources disagree" (app/harness/disagree.py): two cited sources with a different number or year for the same thing
→ one plain line under the answer naming both; code only. The rules block is set here (rules/harness.yaml →
sourcesDisagree; the tests do not depend on the rules file having it)."""

from __future__ import annotations

import pytest

from app.harness import disagree
from app.harness import finalize as F

CFG = {
    "minSharedWords": 2,
    "windowWords": 6,
    "minWindowShared": 1,
    "tolerance": 0.01,
    "maxLines": 1,
    "line": {
        "EN": "Sources differ: {a} gives {x}, {b} gives {y}.",
        "KM": "ប្រភពមិនដូចគ្នា៖ {a} ផ្តល់ {x} ចំណែក {b} ផ្តល់ {y}។",
    },
}


@pytest.fixture
def r(monkeypatch):
    from app.state import rules

    live = rules()
    monkeypatch.setitem(live.harness, "sourcesDisagree", CFG)
    return live


def _src(n: int, site: str, text: str) -> dict:
    return {"n": n, "kind": "WEB", "siteName": site, "title": site, "url": f"https://{site.lower()}.example/x",
            "text": text}  # fmt: skip


MONUMENT = [
    _src(1, "Wikipedia", "The Independence Monument in Phnom Penh stands 37 metres tall. It was built in 1958."),
    _src(2, "Novotel", "The Independence Monument stands 20 metres tall in the centre of Phnom Penh."),
]
ANSWER = "The Independence Monument stands 37 metres tall [1][2]. It was built in 1958 [1]."


def test_two_cited_sources_with_different_heights(r):
    (d,) = disagree.find(ANSWER, MONUMENT, r)
    assert (d.a, d.b, d.x, d.y) == (1, 2, "37 metres", "20 metres")
    (line,) = disagree.lines(ANSWER, MONUMENT, r)
    assert line.startswith("_Sources differ: Wikipedia [1] gives 37 metres, Novotel [2] gives 20 metres._")
    assert "ប្រភពមិនដូចគ្នា" in line


@pytest.mark.parametrize(
    ("answer", "sources"),
    [
        # both sources agree
        (ANSWER, [MONUMENT[0], _src(2, "Novotel", "The Independence Monument stands 37 metres tall.")]),
        # rounding is the same value
        ("The river is 4,900 km long [1][2].", [_src(1, "A", "The Mekong river is 4,900 km long."),
                                                 _src(2, "B", "The Mekong river is 4,909 km long.")]),
        # a different thing in the same sentence: built in 1958, independence in 1953
        ("The monument was built in 1958 [1][2].", [_src(1, "A", "The monument was built in 1958."),
                                                    _src(2, "B", "The monument marks independence in 1953.")]),
        # only one cited source
        ("The Independence Monument stands 37 metres tall [1].", MONUMENT),
        # a bare number (what it counts is unknown)
        ("The monument has 5 levels [1][2].", [_src(1, "A", "The monument has 5 levels."),
                                               _src(2, "B", "The monument has 7 at the top.")]),
        # a different unit is a different thing
        ("The Independence Monument stands 37 metres tall [1][2].",
         [MONUMENT[0], _src(2, "B", "The Independence Monument stands 120 feet tall.")]),
        # the other source is about something else
        ("The Independence Monument stands 37 metres tall [1][2].",
         [MONUMENT[0], _src(2, "B", "The Royal Palace roof is 59 metres high.")]),
    ],
)  # fmt: skip
def test_no_line(r, answer, sources):
    assert disagree.find(answer, sources, r) == []


def test_years_for_the_same_event(r):
    sources = [_src(1, "A", "Angkor Wat was built in the early 12th century, starting in 1113."),
               _src(2, "B", "Construction of Angkor Wat was started in 1122 under Suryavarman II.")]  # fmt: skip
    (d,) = disagree.find("Building of Angkor Wat started in 1113 [1][2].", sources, r)
    assert (d.x, d.y) == ("1113", "1122")


def test_without_the_rules_block_nothing_happens(monkeypatch):
    from app.state import rules

    live = rules()
    monkeypatch.setitem(live.harness, "sourcesDisagree", {})
    assert disagree.lines(ANSWER, MONUMENT, live) == []


def test_history_never_carries_the_line(r):
    from app.features import strip_translation_notes

    (line,) = disagree.lines(ANSWER, MONUMENT, r)
    assert strip_translation_notes(f"{ANSWER}\n\n{line}").strip() == ANSWER


async def test_finalize_adds_one_line_under_a_web_answer(r, monkeypatch):
    # grounding takes [2] off "37 metres" (Novotel gives 20): the line then needs the uncited comparison
    monkeypatch.setitem(r.harness, "sourcesDisagree", {**CFG, "compareUncited": True})
    req = {
        "task": "MESSAGE",
        "attempt": 1,
        "user": {"guardProfile": "STANDARD"},
        "context": {"pipeline": "WEB", "answerLanguage": "English", "outputLanguage": "EN", "sources": MONUMENT},
        "output": {"content": ANSWER, "finishReason": "STOP"},
    }
    res = await F.finalize(req)
    assert res["status"] == "COMPLETED"
    assert res["content"].count("Sources differ:") == 1 and "Novotel [2] gives 20 metres" in res["content"]
    chat = {**req, "context": {**req["context"], "pipeline": "CHAT", "sources": []}}
    assert "Sources differ" not in (await F.finalize(chat))["content"]
