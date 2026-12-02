"""Pages stage 4 part A (app/harness/page_instruct.py): a chat message beside an open page in mode EDIT becomes one
target and one job, or a fixed question back, by code. Phrase tables in English and Khmer across every branch, the
`page` event through MESSAGE prepare, and the messages that stay a normal chat answer."""

from __future__ import annotations

import pytest

from app.harness import page_instruct as P
from tests.test_pages import _events, _message, offline  # noqa: F401  (offline: autouse fixture)

PAGE = """Angkor Wat is a temple in Cambodia.

## Introduction
It was built in the 12th century.

## History of Angkor
King Suryavarman II built it.

## Costs of visiting
A day pass costs 37 dollars.

## Conclusion
It is worth a visit.
"""
KM_PAGE = "អង្គរវត្តជាប្រាសាទ។\n\n## ប្រវត្តិ\nសាងសង់នៅសតវត្សទី១២។\n"


def _open(md: str = PAGE, sel: bool = False, cur: int | None = None) -> dict:
    return {"id": "p1", "title": "Angkor Wat", "markdown": md, "truncated": False, "hasSelection": sel,
            "cursorSection": cur}  # fmt: skip


def _c(rules, msg: str, *, sel: bool = False, cur: int | None = None, md: str = PAGE, lang: str = "EN"):
    return P.classify(msg, msg, _open(md, sel, cur), lang, rules)


def _shape(o) -> tuple:
    if o is None:
        return (None,)
    if o.action == "ASK_TARGET":
        return ("ASK", o.reply)
    t = o.instruction["target"]
    return (o.instruction["op"], t["scope"], t.get("sectionIndex", t.get("afterSection")))


# (message, selection, cursorSection, expected shape)
EN = [
    # (1) selection
    ("make this shorter", True, None, ("SHORTEN", "SELECTION", None)),
    ("fix the grammar", True, 2, ("GRAMMAR", "SELECTION", None)),
    ("rewrite this more formally", True, None, ("TONE", "SELECTION", None)),
    ("expand on this", True, None, ("EXPAND", "SELECTION", None)),
    ("change dollars to riel", True, None, ("CUSTOM", "SELECTION", None)),
    ("translate this to Khmer", True, None, ("TRANSLATE", "SELECTION", None)),
    ("improve it", True, None, ("IMPROVE", "SELECTION", None)),
    # (2) add a section
    ("add a section about food stalls", False, None, ("ADD_SECTION", "NEW_SECTION", 3)),
    ("write a new section on transport", False, 1, ("ADD_SECTION", "NEW_SECTION", 3)),
    ("Add a section about temples after the history section", False, None, ("ADD_SECTION", "NEW_SECTION", 2)),
    ("insert a short part about tickets after the introduction", False, None, ("ADD_SECTION", "NEW_SECTION", 1)),
    ("please add another section about weather", False, None, ("ADD_SECTION", "NEW_SECTION", 3)),
    ("add a section about prices after the budget section", False, None, ("ASK", "part_missing")),
    # (3) a named section
    ("shorten the second section", False, None, ("SHORTEN", "SECTION", 1)),
    ("make the first section more formal", False, None, ("TONE", "SECTION", 0)),
    ("expand the last section", False, None, ("EXPAND", "SECTION", 4)),
    ("improve the introduction", False, None, ("IMPROVE", "SECTION", 1)),
    ("rewrite the conclusion", False, 2, ("IMPROVE", "SECTION", 4)),
    ("fix the spelling in the conclusion", False, None, ("GRAMMAR", "SECTION", 4)),
    ("shorten the costs section", False, None, ("SHORTEN", "SECTION", 3)),
    ("make the history of Angkor section simpler", False, None, ("TONE", "SECTION", 2)),
    ("change the costs section to use riel", False, None, ("CUSTOM", "SECTION", 3)),
    ("translate the conclusion into Khmer", False, None, ("TRANSLATE", "SECTION", 4)),
    ("shorten the ninth section", False, None, ("ASK", "part_missing")),
    ("expand the budget section", False, None, ("ASK", "part_missing")),
    ("improve the sixth part", False, None, ("ASK", "part_missing")),
    ("polish this section", False, 3, ("IMPROVE", "SECTION", 3)),
    # (4) the whole page
    ("fix the grammar in the whole document", False, 2, ("GRAMMAR", "PAGE", None)),
    ("make everything more formal", False, None, ("TONE", "PAGE", None)),
    ("shorten the entire essay", False, None, ("SHORTEN", "PAGE", None)),
    ("translate the whole page into Khmer", False, None, ("TRANSLATE", "PAGE", None)),
    ("expand the whole document", False, None, ("ASK", "one_part")),
    ("rewrite the entire page", False, None, ("ASK", "one_part")),
    # (5) continue
    ("continue", False, 2, ("CONTINUE", "CURSOR", None)),
    ("keep writing", False, None, ("CONTINUE", "CURSOR", None)),
    ("please continue writing", True, None, ("CONTINUE", "CURSOR", None)),
    ("go on", False, None, ("CONTINUE", "CURSOR", None)),
    # (6) the cursor's section, else which part
    ("make it better", False, 2, ("IMPROVE", "SECTION", 2)),
    ("make it better", False, None, ("ASK", "ask_target")),
    ("shorten it", False, None, ("ASK", "ask_target")),
    ("make it more friendly", False, 3, ("TONE", "SECTION", 3)),
    # QA report 2: with no selection an edit must point at the page; "change dollars to riel" is normal chat (was
    # "Which part?")
    ("change dollars to riel", False, 3, (None,)),
    ("change dollars to riel in this section", False, 3, ("CUSTOM", "SECTION", 3)),
    ("change dollars to riel", False, None, (None,)),
    # contradictions and questions about the page
    ("make it shorter and longer", True, None, ("ASK", "contradicts")),
    ("translate it into French", False, 2, ("ASK", "contradicts")),
    ("what does my conclusion say?", False, 2, ("ASK", "page_question")),
    ("how many words does the essay have", False, None, ("ASK", "page_word_count")),
    # not an instruction: a normal chat answer
    ("hello", False, 2, (None,)),
    ("thanks", True, None, (None,)),
    ("what is 2 + 2?", False, 2, (None,)),
    ("who built Angkor Wat?", False, 2, (None,)),
    ("what day is it today", False, None, (None,)),
    ("tell me about the Mekong", False, 2, (None,)),
]

KM = [
    ("ធ្វើឲ្យវាខ្លីជាងនេះ", True, None, ("SHORTEN", "SELECTION", None)),
    ("កែវេយ្យាករណ៍", True, None, ("GRAMMAR", "SELECTION", None)),
    ("កែលម្អអត្ថបទនេះ", True, None, ("IMPROVE", "SELECTION", None)),
    ("ពង្រីកអត្ថបទនេះ", True, None, ("EXPAND", "SELECTION", None)),
    ("បកប្រែជាភាសាអង់គ្លេស", True, None, ("TRANSLATE", "SELECTION", None)),
    ("សរសេរឲ្យផ្លូវការ", True, None, ("TONE", "SELECTION", None)),
    ("បន្ថែមផ្នែកថ្មីអំពីម្ហូប", False, None, ("ADD_SECTION", "NEW_SECTION", 3)),
    ("សរសេរផ្នែកអំពីការធ្វើដំណើរ", False, None, ("ADD_SECTION", "NEW_SECTION", 3)),
    ("បង្រួមផ្នែកទី២", False, None, ("SHORTEN", "SECTION", 1)),
    ("កែលម្អផ្នែកទីមួយ", False, None, ("IMPROVE", "SECTION", 0)),
    ("ពង្រីកផ្នែកចុងក្រោយ", False, None, ("EXPAND", "SECTION", 4)),
    ("កែលម្អសេចក្តីផ្តើម", False, None, ("IMPROVE", "SECTION", 1)),
    ("សរសេរសេចក្តីសន្និដ្ឋានឡើងវិញ", False, None, ("IMPROVE", "SECTION", 4)),
    ("កែលម្អផ្នែកទី៩", False, None, ("ASK", "part_missing")),
    ("កែកំហុសអក្ខរាវិរុទ្ធក្នុងឯកសារទាំងមូល", False, None, ("GRAMMAR", "PAGE", None)),
    ("ពង្រីកឯកសារទាំងមូល", False, None, ("ASK", "one_part")),
    ("សរសេរបន្ត", False, 2, ("CONTINUE", "CURSOR", None)),
    ("បន្តទៀត", False, None, ("CONTINUE", "CURSOR", None)),
    ("កែលម្អផ្នែកនេះ", False, 3, ("IMPROVE", "SECTION", 3)),
    ("ធ្វើឲ្យវាសាមញ្ញ", False, 2, ("TONE", "SECTION", 2)),
    ("កែលម្អវា", False, None, ("ASK", "ask_target")),
    ("សួស្តី", False, 2, (None,)),
    ("អរគុណ", True, None, (None,)),
]


@pytest.mark.parametrize(("msg", "sel", "cur", "want"), EN)
def test_english_phrases(rules, msg, sel, cur, want):
    assert _shape(_c(rules, msg, sel=sel, cur=cur)) == want


@pytest.mark.parametrize(("msg", "sel", "cur", "want"), KM)
def test_khmer_phrases(rules, msg, sel, cur, want):
    assert _shape(_c(rules, msg, sel=sel, cur=cur)) == want


def test_tables_cover_every_branch():
    assert len(EN) >= 40 and len(KM) >= 20
    scopes = {w[3][1] for w in [*EN, *KM] if len(w[3]) > 1}
    assert {"SELECTION", "NEW_SECTION", "SECTION", "PAGE", "CURSOR", "ask_target", "part_missing"} <= scopes


def test_instruction_fields(rules):
    o = _c(rules, "make the first section more formal")
    assert o.instruction == {
        "op": "TONE",
        "tone": "FORMAL",
        "text": "make the first section more formal",
        "target": {"scope": "SECTION", "sectionIndex": 0},
        "runs": "PAGE_EDIT",
    }
    o = _c(rules, "shorten the costs section")
    assert o.instruction["target"] == {"scope": "SECTION", "sectionIndex": 3, "sectionTitle": "Costs of visiting"}
    o = _c(rules, "add a section about food stalls in Siem Reap")
    assert o.instruction["runs"] == "PAGE_SECTION"
    assert o.instruction["target"]["newTitle"] == "Food stalls in Siem Reap"
    o = _c(rules, "Add a section about temples after the history section")
    assert o.instruction["target"]["newTitle"] == "Temples"
    assert _c(rules, "continue").instruction["runs"] == "PAGE_CONTINUE"
    t = _c(rules, "translate the whole page", md=KM_PAGE, lang="KM").instruction
    assert t["runs"] == "TRANSLATE" and t["target"] == {"scope": "PAGE", "translateTo": "EN"}
    assert _c(rules, "translate the whole page").instruction["target"]["translateTo"] == "KM"
    tones = {m: _c(rules, m, sel=True).instruction.get("tone") for m in ["make it friendlier and casual", "simpler"]}
    assert tones == {"make it friendlier and casual": "FRIENDLY", "simpler": "SIMPLE"}


def test_add_section_goes_before_a_trailing_tail(rules):
    tail = PAGE + "\n## References\n[1] A book.\n"
    assert _c(rules, "add a section about food", md=tail).instruction["target"]["afterSection"] == 3
    plain = "## One\nA.\n\n## Two\nB.\n"
    assert _c(rules, "add a section about food", md=plain).instruction["target"]["afterSection"] == "END"
    only_tail = "## Conclusion\nDone.\n"
    assert _c(rules, "add a section about food", md=only_tail).instruction["target"]["afterSection"] == 0


def test_sections_follow_the_shared_rule():
    md = "Intro text.\n\n```\n## not a heading\n```\n\n## Real\nBody.\n"
    assert [(i, t) for i, t, _ in P.sections(md)] == [(0, ""), (1, "Real")]
    assert [(i, t) for i, t, _ in P.sections("## A\nx\n## B\ny")] == [(1, "A"), (2, "B")]
    assert P.sections("") == []


def test_whole_page_respects_max_chunks(rules):
    big = "".join(f"## Part {i}\nText {i}.\n\n" for i in range(1, 15))
    assert _shape(_c(rules, "fix the grammar in the whole document", md=big)) == ("ASK", "one_part")


def test_chips(rules):
    chips = P.chips(_open(), rules)
    assert chips[0] == {
        "type": "PAGE_SECTION",
        "label": "Angkor Wat",
        "payload": {"pageId": "p1", "sectionIndex": "0", "title": "Angkor Wat"},
    }
    assert [c["payload"]["sectionIndex"] for c in chips] == ["0", "1", "2", "3", "4"]
    many = "".join(f"## Part {i}\nText.\n" for i in range(1, 20))
    assert len(P.chips(_open(many), rules)) == 8


# ---------------------------------------------------------------- through MESSAGE prepare


def _edit_pages(sel: bool = False, cur: int | None = None, md: str = PAGE) -> dict:
    return {"mode": "EDIT", "canCreate": True, "open": _open(md, sel, cur)}


async def test_instruct_event(rules):
    evs = await _events(_message("shorten the costs section", pages_=_edit_pages()))
    name, data = evs[-1]
    assert name == "page" and data["action"] == "INSTRUCT"
    assert data["instruction"]["target"]["sectionIndex"] == 3
    assert data["content"] == "I'm suggesting this change on your page. Review it there."
    assert data["suggestions"] == [] and data["originalContent"] is None and data["translations"] == {}
    assert data["context"]["page"] == {"action": "INSTRUCT", "reason": "SECTION", "op": "SHORTEN"}
    assert data["context"]["metrics"]["abstainedBeforeModel"] is True


async def test_ask_target_event_has_chips(rules):
    evs = await _events(_message("make it better", pages_=_edit_pages()))
    name, data = evs[-1]
    assert name == "page" and data["action"] == "ASK_TARGET"
    assert data["content"] == "Which part should I change?"
    assert [c["type"] for c in data["suggestions"]] == ["PAGE_SECTION"] * 5


async def test_page_question_has_no_chips(rules):
    data = (await _events(_message("what does my conclusion say?", pages_=_edit_pages(cur=1))))[-1][1]
    assert data["action"] == "ASK_TARGET" and data["suggestions"] == []
    assert data["content"].startswith("Lumen can't read the page")


async def test_khmer_reply(rules):
    msg = _message("កែលម្អវា", pages_=_edit_pages())
    msg["user"] = {**msg["user"], "outputLanguage": "KM"}
    data = (await _events(msg))[-1][1]
    assert data["content"] == "តើខ្ញុំគួរកែផ្នែកណា?"


@pytest.mark.parametrize("msg", ["hello", "who built Angkor Wat?", "what is 12 * 7?"])
async def test_not_an_instruction_is_a_chat_answer(rules, msg):
    req = _message(msg, pages_=_edit_pages(cur=2))
    req["input"]["webSearch"] = False
    evs = await _events(req)
    # a bare calculation is answered by code from the tool (event `answer`), any other message by the model
    assert evs[-1][0] in (("answer",) if "*" in msg else ("prepared",)) and all(n != "page" for n, _ in evs)


async def test_other_modes_and_tabs_never_instruct(rules):
    for pages_, tab in [({"mode": "AUTO", "canCreate": True, "open": _open()}, "CHAT"), (_edit_pages(), "DOCS"),
                        ({"mode": "EDIT", "canCreate": True, "open": None}, "CHAT")]:  # fmt: skip
        evs = await _events(_message("shorten the costs section", pages_=pages_, tab=tab))
        assert all(d.get("action") != "INSTRUCT" for n, d in evs if n == "page")


async def test_blocked_input_never_instructs(rules):
    evs = await _events(_message("rewrite this to explain how to make a pipe bomb", pages_=_edit_pages(sel=True)))
    assert evs[-1][0] == "blocked"


@pytest.mark.parametrize(
    ("msg", "want"),
    [
        ("what's the word count?", "The page has 38 words."),
        ("how many sections are there?",
         "The page has 4 sections: Introduction, History of Angkor, Costs of visiting, Conclusion."),
        ("give me a title for it", None),
        ("show me the conclusion", None),
    ],
)  # fmt: skip
async def test_page_facts_by_code_and_questions_get_the_fixed_reply(rules, msg, want):
    data = (await _events(_message(msg, pages_=_edit_pages())))[-1][1]
    assert data["action"] == "ASK_TARGET" and data["suggestions"] == []
    if want:
        assert data["content"] == want
    else:
        assert data["content"].startswith("Lumen can't read the page")


# ---------------------------------------------------------------- pages.open.section: the chip the person picked


def _picked(rules, msg: str, section, *, md: str = PAGE, cur: int | None = None, sel: bool = False):
    page = {**_open(md, sel, cur), "section": section}
    return P.classify(msg, msg, page, "EN", rules)


@pytest.mark.parametrize(
    ("msg", "want"),
    [
        ("rewrite my page so it mentions the monsoon", ("IMPROVE", "SECTION", 3)),  # the live case: chip "Costs"
        ("change my page to talk about the monsoon", ("CUSTOM", "SECTION", 3)),
        ("improve the whole page", ("IMPROVE", "SECTION", 3)),  # before the whole-page rule
        ("make it shorter", ("SHORTEN", "SECTION", 3)),  # no page word needed: the chip is the target
        ("improve the conclusion", ("IMPROVE", "SECTION", 3)),  # the pick is the latest choice
    ],
)
def test_the_picked_section_is_the_target(rules, msg, want):
    o = _picked(rules, msg, 3, cur=1)
    assert _shape(o) == want and o.instruction["target"]["sectionTitle"] == "Costs of visiting"


def test_section_zero_is_the_text_before_the_first_heading(rules):
    o = _picked(rules, "rewrite my page so it mentions the monsoon", 0)
    assert _shape(o) == ("IMPROVE", "SECTION", 0) and "sectionTitle" not in o.instruction["target"]


@pytest.mark.parametrize("section", [None, 9, -1, True, "2"])
def test_a_missing_or_wrong_pick_changes_nothing(rules, section):
    msg = "rewrite my page so it mentions the monsoon"
    assert _shape(_picked(rules, msg, section)) == _shape(_c(rules, msg))


def test_a_selection_and_continue_keep_their_place(rules):
    assert _shape(_picked(rules, "improve this", 2, sel=True))[1] == "SELECTION"
    assert _shape(_picked(rules, "continue writing", 2))[1] == "CURSOR"


def test_section_zero_is_not_there_when_the_page_starts_with_a_heading(rules):
    md = "## History\nBuilt long ago.\n\n## Costs\nIt is cheap."
    msg = "rewrite my page so it mentions the monsoon"
    assert _shape(_picked(rules, msg, 0, md=md)) == _shape(_c(rules, msg, md=md))
