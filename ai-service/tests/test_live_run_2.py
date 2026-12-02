# ruff: noqa: F811 — the fixtures imported from test_features / test_web_default are used as parameters
"""The manager's live run on 2026-12-02 (HOST llama3.2), five failures:

1. a report outline without its Conclusion → code adds the template's opening / closing section;
2. "make it shorter" came back longer and cited other sources → the earlier answer is the text to rewrite, finalize
   checks length and citations, one repair, then code fixes it;
3. "a document with all of the information in there" held only the last answer → page CREATE with `fromChat`;
4. Java facts in "what is python" after "what is java" + "in khmer" → a new question gets no earlier answers on WEB;
5. tool answers ("5 miles in km", a Khmer date) → written by code from rules templates, no model call.
Fakes only: no model, no network, no database."""

from __future__ import annotations

import pytest

from app.harness import finalize as F
from app.harness import rewrite_check, structured, tool_answer
from tests.test_features import _events, isolated, live, rembg_home, up  # noqa: F401
from tests.test_owner_language_and_document import AUTO, PREV, _r, nllb  # noqa: F401
from tests.test_web_default import _req, web  # noqa: F401

# ---------------------------------------------------------------- 1. outline: one opening, one closing section

LIVE_OUTLINE = [
    "Introduction to Solar Power",
    "Current Use of Solar Power in Cambodia",
    "Benefits and Challenges of Solar Power",
    "Future Outlook for Solar Power in Cambodia",
    "Challenges to Widespread Adoption",
    "Government Initiatives for Solar Power",
]
FRAME = {
    "opening": {"title": "Introduction", "brief": "The purpose and scope.", "points": ["purpose", "scope"]},
    "closing": {"title": "Conclusion", "brief": "What the findings mean.", "points": ["summary", "recommendations"]},
}


def _outline(titles: list[str], hi: int = 6, frame: dict | None = FRAME):
    obj = {
        "title": "Solar power in Cambodia",
        "sections": [{"title": t, "brief": "b", "points": ["p"]} for t in titles],
    }
    ti = {"sections": {"min": 4, "max": hi}, **({"frame": frame} if frame else {})}
    return structured.semantic("page_outline", obj, ti, _rules())


def _rules():
    from app.state import rules

    return rules()


def test_the_live_outline_gets_its_conclusion_within_the_range():
    data, errs = _outline(LIVE_OUTLINE)
    titles = [s["title"] for s in data["sections"]]
    assert not errs and len(titles) == 6
    assert titles[0] == "Introduction to Solar Power" and titles[-1] == "Conclusion"  # added by code, from the template
    assert "Challenges to Widespread Adoption" in titles  # a body section gave way, not the opening


def test_a_missing_opening_is_added_first_and_references_stay_last():
    data, _ = _outline(["Causes", "Effects", "Summary", "References"], hi=8)
    assert [s["title"] for s in data["sections"]] == ["Introduction", "Causes", "Effects", "Summary", "References"]


def test_no_frame_no_change_and_one_of_each():
    data, _ = _outline(LIVE_OUTLINE, frame=None)
    assert [s["title"] for s in data["sections"]] == LIVE_OUTLINE
    data, _ = _outline(["Overview", "A", "B", "Conclusion"])
    assert [s["title"] for s in data["sections"]] == ["Overview", "A", "B", "Conclusion"]


def test_the_frame_comes_from_the_template(rules):
    from app.harness.pages import outline_frame_of

    plan = {"single": False, "template": {"sections": [FRAME["opening"], {"title": "Main"}, FRAME["closing"]]}}
    assert outline_frame_of(plan, rules) == FRAME
    story = {"template": {"sections": [{"title": "Beginning"}, {"title": "Middle"}, {"title": "Ending"}]}}
    assert outline_frame_of(story, rules) == {} and outline_frame_of({**plan, "single": True}, rules) == {}


# ---------------------------------------------------------------- 2. "make it shorter" is checked by code

EARLIER = (
    "The Independence Monument in Phnom Penh was designed by **Vann Molyvann** [1]. It was built in 1958 to mark "
    "Cambodia's independence from France in 1953 [2]. It stands 37 metres tall and has the shape of a lotus [1]."
)
WEB_HISTORY = [{"role": "user", "content": "who designed the independence monument"},
               {"role": "assistant", "content": EARLIER}]  # fmt: skip


def test_the_rewrite_question_carries_the_earlier_answer_with_its_citations(rules):
    q, info = rewrite_check.plan("make it shorter", EARLIER, rules)
    assert q.startswith("Rewrite your earlier answer below.") and EARLIER in q and "[2]" in q
    assert info["kind"] == "SHORTER" and info["cites"] == [1, 2] and info["earlierChars"] == rewrite_check.size(EARLIER)
    assert rewrite_check.plan("make it simpler", EARLIER, rules)[1]["kind"] == "SIMPLER"
    assert rewrite_check.plan("put it in a table", EARLIER, rules)[1]["kind"] == "FORMAT"  # QA 3
    assert rewrite_check.plan("explain photosynthesis in one sentence", EARLIER, rules) is None


async def test_prepare_sends_the_earlier_answer_as_the_text_to_rewrite(live, web):
    req = _req("make it shorter", WEB_HISTORY)
    req["previousAnswer"] = {**PREV, "sources": []}
    events = await _events(req)
    name, data = events[-1]
    assert name == "prepared" and data["context"]["rewrite"]["kind"] == "SHORTER"
    assert EARLIER in data["messages"][-1]["content"] and web["searched"] == 0


def _fin_rewrite(text: str, attempt: int = 1) -> dict:
    _, info = rewrite_check.plan("make it shorter", EARLIER, _rules())
    ctx = {"pipeline": "CHAT", "answerLanguage": "English", "outputLanguage": "EN", "sources": [], "rewrite": info}
    return {
        "task": "MESSAGE",
        "attempt": attempt,
        "user": {"guardProfile": "STANDARD"},
        "context": ctx,
        "output": {"content": text, "finishReason": "STOP"},
    }


LONGER = (
    EARLIER + " It is one of the most visited places in the city, and it is lit at night [3]. Many people meet there."
)


async def test_a_longer_shorter_answer_gets_one_repair_with_the_reason():
    res = await F.finalize(_fin_rewrite(LONGER))
    assert res["status"] == "SCHEMA_INVALID" and res["attemptsLeft"] == 1
    reason = res["repairMessages"][-1]["content"]
    assert "shorter than the earlier answer" in reason and "remove [3]" in reason


async def test_the_second_miss_is_cut_by_code_never_longer():
    res = await F.finalize(_fin_rewrite(LONGER, attempt=2))
    assert res["status"] == "COMPLETED"
    out = res["content"]
    assert rewrite_check.size(out) <= int(rewrite_check.size(EARLIER) * 0.8) and "[3]" not in out
    assert out.startswith("The Independence Monument")


async def test_a_good_shorter_answer_passes():
    good = "The monument was designed by **Vann Molyvann** [1] and built in 1958 [2]."
    res = await F.finalize(_fin_rewrite(good))
    assert res["status"] == "COMPLETED" and "Vann Molyvann" in res["content"]


# ---------------------------------------------------------------- 3. the whole chat as a page

TWO = [
    {"role": "user", "content": "what is java programming"},
    {"role": "assistant", "content": "Java is a programming language [1]."},
    {"role": "user", "content": "what is python"},
    {"role": "assistant", "content": "Python is a programming language [1]."},
]


@pytest.mark.parametrize(
    "msg",
    [
        "make me a document that contain all of the information that are in there",
        "put everything in a document",
        "create a document with this whole conversation",
        "make a document of the answers above",
    ],
)
async def test_all_answers_go_into_the_page(live, web, nllb, msg):
    name, data = (await _events(_r(msg, history=TWO, pages=AUTO)))[-1]
    assert name == "page" and data["action"] == "CREATE"
    assert data["fromChat"] == {"title": "What is java programming"} and "fromMessage" not in data
    assert data["content"].startswith("I've put the answers from this chat into a page")


@pytest.mark.parametrize("msg", ["put this in a document", "make me a document of it"])
async def test_this_or_it_keeps_the_last_answer(live, web, nllb, msg):
    name, data = (await _events(_r(msg, history=TWO, pages=AUTO)))[-1]
    assert name == "page" and data["fromMessage"]["messageId"] == "m-java" and "fromChat" not in data


async def test_in_there_after_one_answer_is_that_answer(live, web, nllb):
    msg = "make me a document that contain the information in there"
    name, data = (await _events(_r(msg, pages=AUTO)))[-1]
    assert name == "page" and "fromMessage" in data and "fromChat" not in data


# ---------------------------------------------------------------- 4. a new question carries no earlier topic

JAVA = "Java is write once, run anywhere: compiled code runs on all platforms that support Java."
POLLUTED = [
    {"role": "user", "content": "what is java programming"},
    {"role": "assistant", "content": JAVA},
    {"role": "user", "content": "in khmer"},
    {"role": "assistant", "content": JAVA},  # the translated answer: history carries its English original
]


async def test_what_is_python_gets_no_java(live, web):
    req = _req("what is python", POLLUTED)
    req["disabledRules"] = ["quality.smart_search"]  # searched, to check the query too
    events = await _events(req)
    name, data = events[-1]
    assert name == "prepared"
    prompt = "\n".join(m["content"] for m in data["messages"])
    assert "Java" not in prompt and "python" in web["query"].casefold() and "java" not in web["query"].casefold()


async def test_a_follow_up_still_gets_the_earlier_answer(live, web):
    name, data = (await _events(_req("tell me more", POLLUTED)))[-1]
    assert name == "prepared" and any(JAVA in m["content"] for m in data["messages"][:-1])


# ---------------------------------------------------------------- 5. tool-only answers written by code


async def test_five_miles_in_km_has_no_heading_and_no_model_call(live, web):
    events = await _events(_req("5 miles in km"))
    name, data = events[-1]
    assert name == "answer" and not any(n == "prepared" for n, _ in events)
    assert data["content"] == "5 mi = 8.04672 km" and "#" not in data["content"] and data["sources"] == []


async def test_khmer_calculation_both_texts_by_code(live, web, nllb):
    req = _req("១២៥ គុណ ៤")
    req["user"]["outputLanguage"] = "KM"
    name, data = (await _events(req))[-1]
    assert name == "answer" and data["content"] == "១២៥ គុណ ៤ = ៥០០" and data["originalContent"] == "125 × 4 = 500"


def test_khmer_date_line(rules):
    tools = [
        {"tool": "DATETIME", "input": "Current date and time", "output": "Wednesday, 2 December 2026, 11:53 (X)"},
        {"tool": "DATETIME", "input": "Day of the week for 15 January 2026", "output": "Thursday"},
    ]
    assert tool_answer.text(tools, "EN", rules) == "15 January 2026 is a Thursday."
    assert tool_answer.text(tools, "KM", rules) == "១៥ មករា ២០២៦ ត្រូវនឹងថ្ងៃព្រហស្បតិ៍។"


@pytest.mark.parametrize(
    ("msg", "only"),
    [
        ("what day is 15 January 2026?", True),
        ("how many days until 1 January 2027", True),
        ("5 miles in km and explain how to convert", False),
        ("what is 125 / 5? show your working", False),
    ],
)
def test_tool_only_detection(rules, msg, only):
    from datetime import datetime

    from app.harness.router import route
    from app.harness.tools import run_tools

    rt = route(rules, task="MESSAGE", tab="CHAT", web_search=False, web_enabled=False, original=msg,
               model_input=msg, current_year=2026, math_detected=True)  # fmt: skip
    tools = run_tools(msg, msg, rt.intents, datetime(2026, 12, 2, 11, 53), "Asia/Phnom_Penh", rules.harness["tools"])
    assert tool_answer.is_tool_only(msg, msg, tools, rules) is only


def test_a_sentence_that_disagrees_with_the_tool_is_removed():
    tools = [{"tool": "CALCULATOR", "input": "125 * 4", "output": "500"}]
    text = "125 * 4 is 500. So 125 × 4 = 510 in total. Multiplying is repeated adding."
    assert tool_answer.drop_contradictions(text, tools) == "125 * 4 is 500. Multiplying is repeated adding."


async def test_a_tool_answer_with_more_keeps_no_heading():
    req = {
        "task": "MESSAGE",
        "attempt": 1,
        "user": {"guardProfile": "STANDARD"},
        "context": {"pipeline": "CHAT", "answerLanguage": "English", "outputLanguage": "EN", "sources": [],
                    "tools": [{"tool": "UNIT", "input": "5 mi", "output": "8.04672 km"}]},
        "output": {"content": "## Distance Conversion\n\nOne mile is about 1.609 km, so 5 miles is 8.04672 km.",
                   "finishReason": "STOP"},
    }  # fmt: skip
    res = await F.finalize(req)
    assert res["status"] == "COMPLETED" and "#" not in res["content"] and "8.04672 km" in res["content"]


# ---------------------------------------------------------------- QA 3: a format request alone rewrites the answer


@pytest.mark.parametrize(
    ("msg", "key"),
    [("make it 20 words", "maxWords"), ("in 3 bullet points", "bullets"), ("in one sentence", "oneSentence")],
)
async def test_a_format_request_after_an_answer_is_a_checked_rewrite(live, web, msg, key):
    req = _req(msg, WEB_HISTORY)
    req["previousAnswer"] = {**PREV, "sources": []}
    name, data = (await _events(req))[-1]
    assert name == "prepared", data
    ctx = data["context"]
    assert ctx["rewrite"]["kind"] == "FORMAT" and key in ctx["answerFormat"]
    assert EARLIER in data["messages"][-1]["content"] and web["searched"] == 0


async def test_make_it_20_words_is_cut_to_20_and_keeps_only_earlier_citations():
    _, info = rewrite_check.plan("make it 20 words", EARLIER, _rules())
    ctx = {"pipeline": "CHAT", "answerLanguage": "English", "outputLanguage": "EN", "sources": [], "rewrite": info,
           "answerFormat": {"maxWords": 20}}  # fmt: skip
    req = {"task": "MESSAGE", "attempt": 2, "user": {"guardProfile": "STANDARD"}, "context": ctx,
           "output": {"content": EARLIER + " It is lit at night [3].", "finishReason": "STOP"}}  # fmt: skip
    res = await F.finalize(req)
    assert res["status"] == "COMPLETED"
    assert len(rewrite_check._CITE_RUN.sub("", res["content"]).split()) <= 20 and "[3]" not in res["content"]
