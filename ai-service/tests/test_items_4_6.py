"""Item 4: code that would cut more than half of an answer asks the model once to rewrite it (answerFormat.
rewriteOnBigCut). Item 6: a current-info answer whose newest source is not fresh gets a dated "nothing newer" line
(web.freshness.newestLine)."""

from __future__ import annotations

from datetime import date
from types import SimpleNamespace

from app.harness import finalize as F
from app.web import trust
from tests.test_first_minute import _chat_fin

# ---------------------------------------------------------------- item 4


def _ideas(n: int) -> str:
    return "Here are some ideas:\n\n" + "\n".join(
        f"- Idea {i}: go outside and look at the trees for a while." for i in range(n)
    )


BORED = {"maxWords": 400, "maxItems": 6, "noHeadings": True, "smallTalk": True}  # a generous ceiling: items cut only


async def test_a_big_cut_asks_for_a_rewrite_on_the_first_attempt(rules):
    res = await F.finalize(_chat_fin(_ideas(20), fmt=BORED))  # 6 of 20 items would be kept
    assert res["status"] == "SCHEMA_INVALID" and res["attemptsLeft"] >= 1
    assert "needs no cutting" in res["repairMessages"][-1]["content"]


async def test_the_second_answer_is_cut_and_kept(rules):
    res = await F.finalize(_chat_fin(_ideas(20), fmt=BORED, attempt=2))
    assert res["status"] == "COMPLETED" and res["content"].count("- Idea") == 6


async def test_a_small_cut_is_just_made(rules):
    res = await F.finalize(_chat_fin(_ideas(8), fmt=BORED))
    assert res["status"] == "COMPLETED" and res["content"].count("- Idea") == 6


async def test_a_short_answer_is_never_asked_again(rules):
    short = "Ideas:\n\n" + "\n".join(f"- Walk {i}." for i in range(12))
    res = await F.finalize(_chat_fin(short, fmt=BORED))
    assert res["status"] == "COMPLETED"


async def test_off_in_the_rules(rules, monkeypatch):
    from app.state import rules as live  # the rules finalize reads (another test may have loaded a fresh copy)

    big = {**live().harness["answerFormat"]["rewriteOnBigCut"], "enabled": False}
    monkeypatch.setitem(live().harness["answerFormat"], "rewriteOnBigCut", big)
    res = await F.finalize(_chat_fin(_ideas(20), fmt=BORED))
    assert res["status"] == "COMPLETED"


async def test_the_model_test_profile_is_never_asked_again(rules):
    req = _chat_fin(_ideas(20), fmt=BORED)
    req["user"]["guardProfile"] = "TEST"
    assert (await F.finalize(req))["status"] == "COMPLETED"


# ---------------------------------------------------------------- item 6

TODAY = date(2026, 12, 2)


def _c(published):
    return SimpleNamespace(published_at=published)


def test_newest_date_only_when_nothing_is_fresh(rules):
    assert trust.newest_not_fresh([_c("2026-06-01"), _c("2025-03-14"), _c(None)], TODAY, rules) == date(2026, 6, 1)
    assert trust.newest_not_fresh([_c("2026-11-25"), _c("2025-03-14")], TODAY, rules) is None  # a fresh source
    assert trust.newest_not_fresh([_c(None), _c(None)], TODAY, rules) is None  # nothing dated
    assert trust.newest_not_fresh([], TODAY, rules) is None


def _ctx(**extra):
    return {"sources": [{"n": 1, "trust": "HIGH"}], **extra}


def test_the_dated_line_in_english_and_khmer(rules):
    ctx = _ctx(newestSource="2026-06-01", searchedOn="2026-12-02")
    (line,) = trust.reader_lines("The exam results were announced in June 2026 [1].", ctx, rules)
    assert line.startswith(
        "_Searched on 2 December 2026: the newest source found is dated 1 June 2026; nothing newer was found._"
    )
    assert "២ ធ្នូ ២០២៦" in line and "១ មិថុនា ២០២៦" in line


def test_no_line_without_the_dates(rules):
    assert trust.reader_lines("The results came out [1].", _ctx(), rules) == []


def test_history_never_carries_the_dated_line(rules):
    ctx = _ctx(newestSource="2026-06-01", searchedOn="2026-12-02")
    answer = "The exam results were announced in June 2026 [1]."
    (line,) = trust.reader_lines(answer, ctx, rules)
    assert trust.strip_reader_lines(f"{answer}\n\n{line}", rules).strip() == answer


async def test_finalize_adds_the_dated_line_under_a_web_answer(rules):
    text = "The grade 12 exam results were announced on 1 June 2026."
    src = {"n": 1, "kind": "WEB", "siteName": "Ministry", "title": "Results", "url": "https://moeys.gov.kh/x",
           "chunkId": None, "text": text, "trust": "HIGH"}  # fmt: skip
    req = {"task": "MESSAGE", "attempt": 1, "user": {"guardProfile": "STANDARD"},
           "context": {"pipeline": "WEB", "answerLanguage": "English", "outputLanguage": "EN", "sources": [src],
                       "newestSource": "2026-06-01", "searchedOn": "2026-12-02"},
           "output": {"content": "The grade 12 exam results were announced on 1 June 2026 [1].",
                      "finishReason": "STOP"}}  # fmt: skip
    res = await F.finalize(req)
    assert res["status"] == "COMPLETED" and res["content"].count("nothing newer was found") == 1
