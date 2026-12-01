# ruff: noqa: F811 — the fixtures imported from test_features are used as parameters
"""Broad questions get the default shape (HARNESS.md §9.5): overview, then headings and bullets. Source talk in prose
is removed (F3c)."""

from __future__ import annotations

import pytest

from app.harness import answer_shape, source_labels
from tests.test_features import _events, _finalize, _message, isolated, live, rembg_home, up  # noqa: F401

KW = {"task": "MESSAGE", "pipeline": "CHAT", "wanted_format": {}, "intents": [], "tools": [], "answer_length": "NORMAL"}


@pytest.mark.parametrize(
    "q",
    [
        "what is spring",
        "explain photosynthesis",
        "how does a vaccine work",
        "tell me about angkor wat",
        "who was albert einstein",
        "compare cats and dogs as pets",
        "i have an exam tomorrow, what is mitosis",
        "what is the difference between weather and climate",
        "what are the causes of world war 1",
    ],
)
def test_broad_questions(rules, q):
    assert answer_shape.is_broad(q, rules, **KW)


@pytest.mark.parametrize(
    "q",
    [
        "what is the capital of france",
        "who is the prime minister of cambodia",
        "what is the weather like in cambodia",
        "what is the gold price today",
        "what is 15% of 200",
        "how many moons does mars have",
        "what does metaphor mean",
        "when did the khmer empire end",
        "thanks",
    ],
)
def test_narrow_questions_keep_their_shape(rules, q):
    assert not answer_shape.is_broad(q, rules, **KW)


@pytest.mark.parametrize(
    "change",
    [
        {"wanted_format": {"oneSentence": True}},  # a format the user asked for wins
        {"tools": [{"tool": "CALCULATOR"}]},
        {"intents": ["GREETING"]},
        {"answer_length": "SHORT"},  # the owner's length setting wins
        {"pipeline": "RAG"},
        {"task": "TITLE"},
    ],
)
def test_never_shaped(rules, change):
    assert not answer_shape.is_broad("explain photosynthesis", rules, **{**KW, **change})


def test_hint_keeps_the_length_setting(rules):
    assert "150-300 words" in answer_shape.hint(rules, "NORMAL")
    assert "words" not in answer_shape.hint(rules, "DETAILED")


PLAIN = "".join(
    f"Spring is the season between winter and summer, part {n}. " * 4 + "\n\n" for n in range(5)
)  # 180 words


def test_needs_restructure(rules):
    assert answer_shape.needs_restructure(PLAIN, rules)
    assert not answer_shape.needs_restructure("Spring is warm. " * 5, rules)  # short: fine as it is
    assert not answer_shape.needs_restructure(PLAIN + "- **Weather:** warmer", rules)
    assert not answer_shape.needs_restructure("## Weather\n\n" + PLAIN, rules)
    assert answer_shape.needs_restructure(PLAIN + "```\n- not a list\n```", rules)  # a list in code does not count


async def test_prepare_adds_the_hint_only_to_broad_questions(live):
    for text, shaped in (("explain photosynthesis", True), ("what is the capital of france", False)):
        data = (await _events(_message(content=text)))[-1][1]
        assert (data["context"].get("answerShape") == "BROAD") is shaped, text
        assert ("(Answer shape:" in data["messages"][-1]["content"]) is shaped, text


def test_finalize_asks_once_to_restructure(rules):
    ctx = {"answerShape": "BROAD"}
    res = _finalize(PLAIN, "EN", ctx)
    assert res["status"] == "SCHEMA_INVALID" and res["attemptsLeft"] == 1
    assert res["repairMessages"][-1]["content"] == rules.harness["answerShape"]["repairMessage"]
    assert _finalize(PLAIN, "EN", {})["status"] == "COMPLETED"  # not a broad question
    assert _finalize("Spring is warm.\n\n- **Weather:** mild", "EN", ctx)["status"] == "COMPLETED"


@pytest.mark.parametrize(
    ("raw", "clean"),
    [
        ("According to the source [1], spring starts in March.", "Spring starts in March [1]."),
        ("- According to **Source 2** [2], the equinox is on 20 March.", "- The equinox is on 20 March [2]."),
        ("Additionally, the source states that spring is warm [2].", "Additionally, spring is warm [2]."),
        ("The source [1] mentions that **spring** is warm.", "**Spring** is warm [1]."),
        (
            "It starts in March, according to the sources [1, 3], and ends in June.",
            "It starts in March, and ends in June [1, 3].",
        ),
        ("Based on the information provided, spring is warm.", "Spring is warm."),
        # not a safe form: left for the mode text to prevent
        (
            "Additionally, the source defines spring as a season.",
            "Additionally, the source defines spring as a season.",
        ),
        ("```\nAccording to the source, x\n```", "```\nAccording to the source, x\n```"),
    ],
)
def test_source_talk_is_removed(rules, raw, clean):
    narration = rules.patterns["style.sourceNarration"]
    assert source_labels.clean(raw, rules.harness["style"], narration) == clean


@pytest.mark.parametrize(
    ("raw", "clean"),
    [
        ("One-line takeaway: Spring is a season [3].", "Spring is a season [3]."),
        ("**Key takeaway:** spring is warm.", "Spring is warm."),
        ("Takeaway: it works.", "It works."),
        ("## Summary", "## Summary"),  # a heading stays
        ("Summary:", "Summary:"),  # a label alone on its line stays
        ("The summary: it is warm.", "The summary: it is warm."),
    ],
)
def test_summary_labels_are_dropped(rules, raw, clean):
    assert answer_shape.drop_labels(raw, rules) == clean


def test_finalize_drops_the_label_on_broad_answers():
    text = "Spring is warm.\n\n- **Weather:** mild\n\nOne-line takeaway: Spring is the mild season."
    assert _finalize(text, "EN", {"answerShape": "BROAD"})["content"].endswith("\n\nSpring is the mild season.")
    assert "One-line takeaway" in _finalize(text, "EN", {})["content"]  # only for broad answers


OVERVIEW = "Photosynthesis is how plants make food from light [1]. It also releases oxygen."


def test_overview_repeat_and_its_empty_heading_are_dropped():
    text = (
        f"{OVERVIEW}\n\n## What is Photosynthesis?\n\n- **Photosynthesis:** Photosynthesis is how plants make food "
        "from light.\n\n## How it works\n\n- **Light:** chlorophyll absorbs light [2]\n- It also releases oxygen [1].\n"
        "- **Water:** roots take up water"
    )
    out = answer_shape.drop_overview_repeats(text)
    assert out == (
        f"{OVERVIEW}\n\n## How it works\n\n- **Light:** chlorophyll absorbs light [2]\n- **Water:** roots take up water"
    )
    assert answer_shape.drop_overview_repeats(out) == out  # idempotent


@pytest.mark.parametrize(
    "text",
    [
        f"{OVERVIEW}\n\n## How it works\n\n- Plants make food from light and water.",  # similar, not the same
        "## Overview\n\nPhotosynthesis is how plants make food from light.\n\n- Photosynthesis is how plants make food "
        "from light.",  # no plain overview paragraph first
        f"{OVERVIEW}\n\n```\nPhotosynthesis is how plants make food from light.\n```",  # code is never touched
        "Yes.\n\n- Yes.",  # too short to judge
    ],
)
def test_overview_left_alone(text):
    assert answer_shape.drop_overview_repeats(text) == text


def test_repeated_paragraph_and_numbered_list():
    steps = "1. Photosynthesis is how plants make food from light.\n2. Light is absorbed.\n3. Sugar is made."
    text = f"{OVERVIEW}\n\n## Steps\n\n{steps}"
    res = _finalize(text, "EN", {"answerShape": "BROAD"})
    assert res["content"] == f"{OVERVIEW}\n\n## Steps\n\n1. Light is absorbed.\n2. Sugar is made."
    para = f"{OVERVIEW}\n\n## Summary\n\nIt also releases oxygen."
    assert _finalize(para, "EN", {"answerShape": "BROAD"})["content"] == OVERVIEW
    assert _finalize(para, "EN", {})["content"] == para  # only broad answers
