"""QA report 2 (2026-12-02) on the EDIT-mode chat link (app/harness/page_instruct.py, rules/harness.yaml →
pages.instruction), with QA's exact phrases.

A. A question about the page must get the fixed "can't read the page" reply, never a model answer without the page.
B. Ordinary chat beside an open page must not become an edit of the cursor's section; deleting a section gets a
   fixed reply; "at the end / at the start" leave a new section's title; "simplify" is an instruction.
Also: a link text across a line break is removed with its link (pages.link_policy)."""

from __future__ import annotations

import pytest

from app.harness import page_instruct as P
from app.harness import pages

PAGE = """Notes on Tonle Sap.

## Fishing
Families fish all year.

## Costs
A boat costs 300 dollars.

## History
The lake fed Angkor.

## Conclusion
The lake matters.
"""
FISHING = 1  # cursor on "Fishing", no selection


def _c(rules, msg: str, *, sel: bool = False, cur: int | None = FISHING):
    page = {"id": "p1", "title": "Tonle Sap", "markdown": PAGE, "hasSelection": sel, "cursorSection": cur}
    return P.classify(msg, msg, page, "EN", rules)


@pytest.mark.parametrize(
    "msg",
    [
        "summarize this page",
        "summarise the fishing section",
        "review the page",
        "read my page back to me",
        "give me feedback on my essay",
        "what did I write about fishing?",
        "list the headings",
        "tell me what the costs section says",
        "is the history section accurate?",
        "what are the weaknesses of my argument?",
        # Khmer equivalents (KM: review)
        "សង្ខេបទំព័រនេះ",
        "ពិនិត្យអត្ថបទរបស់ខ្ញុំ",
        "សូមផ្តល់មតិយោបល់លើអត្ថបទរបស់ខ្ញុំ",
        "ខ្ញុំបានសរសេរអំពីអ្វី?",
    ],
)
def test_a_question_about_the_page_gets_the_fixed_reply(rules, msg):
    for sel in (False, True):
        o = _c(rules, msg, sel=sel)
        assert o is not None and o.action == "ASK_TARGET" and o.reply == "page_question" and not o.chips


@pytest.mark.parametrize("msg", ["improve my study habits", "translate 'good morning' to Khmer"])
def test_ordinary_chat_is_not_an_edit(rules, msg):
    assert _c(rules, msg) is None


@pytest.mark.parametrize("msg", ["delete the costs section", "remove the conclusion"])
def test_deleting_a_section_gets_a_fixed_reply(rules, msg):
    o = _c(rules, msg)
    assert o.action == "ASK_TARGET" and o.reply == "cant_delete" and o.instruction is None


def test_replacing_a_section_is_a_proposal_for_that_section(rules):
    # not a delete: the new text is shown as a proposal on the Conclusion, which the person accepts or rejects
    o = _c(rules, "replace the conclusion with a poem")
    assert o.instruction["op"] == "CUSTOM" and o.instruction["target"]["sectionTitle"] == "Conclusion"


@pytest.mark.parametrize(
    ("msg", "after"),
    [
        ("add a section called Climate Change at the end", "END"),
        ("add a section called Climate Change at the start", 0),
        ("add a section called Climate Change", 3),  # no place words: before the Conclusion, as before
    ],
)
def test_new_section_place_words_leave_the_title(rules, msg, after):
    t = _c(rules, msg).instruction["target"]
    assert t["newTitle"] == "Climate Change" and t["afterSection"] == after


def test_simplify_is_an_instruction_on_the_named_section(rules):
    o = _c(rules, "simplify the language in the costs section")
    assert o.instruction["op"] == "TONE" and o.instruction["tone"] == "SIMPLE"
    assert o.instruction["target"] == {"scope": "SECTION", "sectionIndex": 2, "sectionTitle": "Costs"}


@pytest.mark.parametrize(
    ("msg", "op"),
    [("make it better", "IMPROVE"), ("improve the writing", "IMPROVE"), ("shorten this", "SHORTEN")],
)
def test_an_edit_that_points_at_the_page_still_uses_the_cursor(rules, msg, op):
    o = _c(rules, msg)
    assert o.instruction["op"] == op and o.instruction["target"]["sectionIndex"] == FISHING


def test_a_selection_still_takes_any_edit(rules):
    assert _c(rules, "improve my study habits", sel=True).instruction["target"]["scope"] == "SELECTION"


def test_cant_delete_has_both_languages(rules):
    from app.guard.engine import texts

    pair = texts(rules, "cant_delete", "pages")
    assert pair["EN"].startswith("I can't delete sections yet") and pair["KM"]


def test_a_link_text_across_a_line_break_leaves_nothing_behind(rules):
    body, removed = pages.link_policy("Good text. See [cl\nick](http://evil.example/x) now. Last one.", [], rules)
    assert removed == 1 and "[" not in body and "](" not in body and "link removed" not in body
    assert "evil" not in body
