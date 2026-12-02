# ruff: noqa: F811 — the fixtures imported from test_features / test_web_default are used as parameters
"""Owner bug 2026-12-02 ("put those information in a document for me" after a photosynthesis answer opened no page):
any wording of "put the answer in a document" opens a page from the earlier answer; the closing "I am not sure about
the most current information" hedge goes; bold lines used as headings become real headings."""

from __future__ import annotations

import pytest

from app.harness import finalize as F
from app.harness import pages
from app.harness import style as S
from app.state import rules as live_rules
from tests.test_features import _events, isolated, live, rembg_home, up  # noqa: F401
from tests.test_owner_language_and_document import AUTO, _r, nllb  # noqa: F401
from tests.test_web_default import _req, web  # noqa: F401

OWNER = "put those information in a document for me"

EN_YES = [
    OWNER,
    "Put those information in a document for me.",
    "put this informations in a document",
    "put these information in a documents",
    "put it in a docuemnt",
    "put it in a documnet please",
    "put this in docment",
    "put that in document",
    "put the answer in a document",
    "put the information in a doc for me",
    "put everything in a document",
    "put all of it in a file",
    "put what you said in a document",
    "put what you wrote into a doc",
    "add this to a document",
    "add the answer to a new document please",
    "save this as a document",
    "save it in a file for me",
    "save the information to a pdf",
    "move this into a document",
    "move it to a page",
    "turn this into a doc",
    "turn the answer into notes",
    "make this a document",
    "make it into a document please",
    "make a document of this",
    "make notes of this for me",
    "create a document from the answer",
    "create a document with this information",
    "convert this to a word document",
    "convert it into a pdf",
    "export this as a document",
    "export it to a google doc",
    "write this in a document",
    "write it down in a document for me",
    "copy this into a document",
    "copy the answer to a file",
    "keep this in a document",
    "store this information in a file",
    "can you put this in a document?",
    "could you put those information into a document for me please",
    "please put it in a document",
    "i want this in a document",
    "i need these information in a doc",
    "hey can you save all that to a file",
    "put the above in a document",
    "put this here in a document",
    "compile the information into a document",
    "gather everything above into a doc",
    "put those infos in a file for me pls",
    "put this in a separate document",
]

KM_YES = [
    "ដាក់វាចូលក្នុងឯកសារ",
    "ដាក់ព័ត៌មាននេះក្នុងឯកសារ",
    "ដាក់ព័ត៌មានទាំងនេះចូលក្នុងឯកសារឲ្យខ្ញុំ",
    "សូមដាក់វាក្នុងឯកសារ",
    "ជួយដាក់ចម្លើយនេះក្នុងឯកសារផង",
    "បង្កើតឯកសារមួយឲ្យខ្ញុំ",
    "បង្កើតឯកសារពីព័ត៌មាននេះ",
    "បង្កើតឯកសារពីចម្លើយនេះឲ្យខ្ញុំ",
    "រក្សាទុកវាជាឯកសារ",
    "រក្សាទុកព័ត៌មាននេះក្នុងឯកសារ",
    "បម្លែងវាទៅជាឯកសារ",
    "ចម្លងវាទៅក្នុងឯកសារ",
    "សរសេរវាក្នុងឯកសារមួយ",
    "ធ្វើវាជាឯកសារ",
    "ដាក់ទាំងអស់ចូលក្នុងឯកសារ",
    "តើអាចដាក់វាក្នុងឯកសារបានទេ",
    "ដាក់អ្វីដែលអ្នកនិយាយក្នុងឯកសារ",
    "បញ្ចូលព័ត៌មានខាងលើទៅក្នុងឯកសារ",
    "ដាក់វាក្នុងទំព័រ",
]

NO = [
    "what is a document",
    "what is a pdf file",
    "how do I put this in a document",
    "how can I save a file as pdf",
    "why do we make notes",
    "where is the file saved",
    "is this document correct",
    "do you make documents",
    "put together a document about volcanoes",
    "make a document about the French revolution",
    "create a document on photosynthesis for my class",
    "write notes on the water cycle",
    "make a 500 word document of this",
    "write a document that explains climate change",
    "save the volcano facts in a document",
    "put the history of Cambodia in a document",
    "read this document",
    "summarize this document",
    "delete the file",
    "translate this document to khmer",
    "explain what a pdf is",
    "the document is too long",
    "tell me more about photosynthesis",
    "can you make it shorter",
    "ធ្វើម៉េចដាក់វាក្នុងឯកសារ",
    "ឯកសារគឺជាអ្វី",
    "បង្កើតឯកសារអំពីភ្នំភ្លើង",
    "របៀបរក្សាទុកឯកសារ",
]


@pytest.mark.parametrize("msg", EN_YES + KM_YES)
def test_any_wording_of_put_the_answer_in_a_document(rules, msg):
    assert pages.from_answer_request(msg, msg, live_rules()), msg


@pytest.mark.parametrize("msg", NO)
def test_questions_and_new_topics_are_not_the_earlier_answer(rules, msg):
    assert not pages.from_answer_request(msg, msg, live_rules()), msg


def test_the_lists_are_long_enough():
    assert len(EN_YES) >= 40 and len(KM_YES) >= 15 and len(NO) >= 20


def test_typo_tolerance_is_one_edit():
    assert pages._one_edit("docuemnt", "document") and pages._one_edit("documnet", "document")
    assert pages._one_edit("docment", "document") and pages._one_edit("documentt", "document")
    assert not pages._one_edit("dcmnt", "document") and not pages._one_edit("argument", "document")


@pytest.mark.parametrize("msg", [OWNER, "put those infos in a file for me pls", "ដាក់ព័ត៌មាននេះក្នុងឯកសារ"])
async def test_the_owner_sentence_opens_a_page_from_the_earlier_answer(live, web, nllb, msg):
    events = await _events(_r(msg, pages=AUTO))
    name, data = events[-1]
    assert name == "page" and not any(n == "prepared" for n, _ in events)
    assert data["action"] == "CREATE" and "plan" not in data
    assert data["fromMessage"] == {"messageId": "m-java", "title": "What is java programming"}


async def test_put_everything_in_a_document_takes_the_whole_chat(live, web, nllb):
    name, data = (await _events(_r("put everything in a document for me", pages=AUTO)))[-1]
    assert name == "page" and data["fromChat"] == {"title": "What is java programming"}


async def test_a_new_topic_still_goes_to_the_writing_path(live, web, nllb):
    name, data = (await _events(_r("put together a document about volcanoes", pages=AUTO)))[-1]
    assert name == "page" and "plan" in data and "fromMessage" not in data


# ---------------------------------------------------------------- the closing hedge


OWNER_ANSWER = (
    "**Photosynthesis: The Process by Which Plants Produce Energy**\n\n"
    "Photosynthesis is the process plants use to make food from sunlight.\n\n"
    "**What is Photosynthesis?**\n\nIt turns light, water and carbon dioxide into glucose and oxygen.\n\n"
    "**Why is it Important?**\n\nIt makes the oxygen we breathe.\n\n"
    "Please note that I am not sure about the most current information on photosynthesis."
)


def _fin(content: str, intents: list[str] | None = None, sources: list | None = None) -> dict:
    return {
        "task": "MESSAGE",
        "attempt": 1,
        "user": {"guardProfile": "STANDARD"},
        "context": {
            "pipeline": "CHAT",
            "answerLanguage": "English",
            "outputLanguage": "EN",
            "sources": sources or [],
            "routing": {"intents": intents or [], "notes": [], "suggestions": []},
        },
        "output": {"content": content, "finishReason": "STOP"},
    }


async def test_the_owner_answer_loses_the_hedge_and_the_fake_headings(rules):
    res = await F.finalize(_fin(OWNER_ANSWER))
    out = res["content"]
    assert res["status"] == "COMPLETED"
    assert "not sure about the most current" not in out
    assert "**" not in out
    assert "## What is Photosynthesis?" in out and "## Why is it Important?" in out
    assert out.rstrip().endswith("It makes the oxygen we breathe.")


@pytest.mark.parametrize(
    "hedge",
    [
        "Please note that I am not sure about the most current information on photosynthesis.",
        "I'm not sure about the most recent research on this topic.",
        "Please note that this information may not be up to date.",
        "This information may not be the latest.",
        "Keep in mind that as of my last update in 2023, this was true.",
        "My knowledge cutoff is 2023, so things may have changed.",
        "For the latest information, check the official website.",
        "I recommend checking reliable sources for the most current information.",
    ],
)
def test_closing_hedges_go(rules, hedge):
    text = "Plants make sugar from light.\n\nThey also release oxygen. " + hedge
    assert F.drop_hedge(text, {"routing": {"intents": []}}, live_rules()) == (
        "Plants make sugar from light.\n\nThey also release oxygen."
    )
    alone = "Plants make sugar from light.\n\n" + hedge
    assert F.drop_hedge(alone, {"routing": {"intents": []}}, live_rules()) == "Plants make sugar from light."


@pytest.mark.parametrize(
    "line", ["I don't know the exact number.", "I'm not sure.", "I am not sure which year it opened."]
)
def test_a_real_i_dont_know_stays(rules, line):
    text = "The bridge is long. " + line
    assert F.drop_hedge(text, {"routing": {"intents": []}}, live_rules()) == text


def test_current_events_without_sources_keep_the_hedge(rules):
    text = "The price changes often. I'm not sure about the most recent information on this."
    ctx = {"routing": {"intents": ["CURRENT_INFO"]}, "sources": []}
    assert F.drop_hedge(text, ctx, live_rules()) == text
    with_sources = {**ctx, "sources": [{"n": 1}]}
    assert F.drop_hedge(text, with_sources, live_rules()) == "The price changes often."


def test_a_whole_answer_that_is_a_hedge_is_kept(rules):
    text = "I'm not sure about the most recent information on this."
    assert F.drop_hedge(text, {"routing": {"intents": []}}, live_rules()) == text


# ---------------------------------------------------------------- bold lines used as headings


def _style(text: str) -> str:
    r = live_rules()
    return S.restyle(text, r.harness["style"], r.patterns)


def test_bold_lines_inside_a_run_of_lines_become_headings(rules):
    text = (
        "Photosynthesis is how plants make food.\n**What is Photosynthesis?**\nIt turns light into sugar.\n"
        "**Key Steps:**\n1. Light is absorbed.\n2. Water is split."
    )
    assert _style(text) == (
        "Photosynthesis is how plants make food.\n\n## What is Photosynthesis?\n\nIt turns light into sugar.\n\n"
        "## Key Steps\n\n1. Light is absorbed.\n2. Water is split."
    )


def test_a_bold_question_opening_sections_is_a_heading_and_alone_is_plain(rules):
    assert _style("**What is Photosynthesis?**\n\nIt is a process.\n\n**Why is it Important?**\n\nOxygen.") == (
        "## What is Photosynthesis?\n\nIt is a process.\n\n## Why is it Important?\n\nOxygen."
    )
    assert _style("**What is Photosynthesis?**\n\nIt is a process.") == "What is Photosynthesis?\n\nIt is a process."


def test_a_long_bold_line_is_plain_text(rules):
    long = "**The Light-Dependent Reactions and the Calvin Cycle Working Together in the Chloroplast**"
    out = _style("Intro.\n\n" + long + "\n\nThey work together.")
    assert "**" not in out and "The Light-Dependent Reactions" in out


def test_one_word_labels_stay_bold(rules):
    assert _style("**Example:**\nLet's say x is 2.") == "**Example:**  \nLet's say x is 2."


@pytest.mark.parametrize("text", [OWNER_ANSWER, "Intro.\n**What is it?**\nText.\n**Key Steps:**\n- a\n- b"])
def test_the_new_heading_rules_are_idempotent(rules, text):
    once = _style(text)
    assert _style(once) == once
