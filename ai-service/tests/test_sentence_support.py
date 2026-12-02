"""Entailment-lite support (rules/harness.yaml → grounding.sentenceSupport): one source sentence with the same word
stems, numbers, names and negation supports a sentence that both window scores miss."""

from __future__ import annotations

import copy

import pytest

from app.harness import grounding as gv
from app.state import rules

ABSTAIN = "I couldn't find this in your documents."
SOURCE = (
    "The garden is open every day. "
    "The explorer founding the museum collected orchid specimens in 1860. "
    "Tickets are sold at the gate."
)


def _cfg(**over):
    cfg = copy.deepcopy(rules().harness["grounding"])
    cfg["sentenceSupport"].update(over)
    return cfg


async def _check(text, source=SOURCE, cfg=None):
    srcs = [{"n": 1, "chunkId": "a", "text": source}]
    return await gv.verify(text, srcs, {}, cfg or rules().harness["grounding"], ABSTAIN)


async def test_a_reworded_sentence_with_other_word_forms_is_supported_and_cited():
    text = "Explorers founded museums by collecting orchids in 1860."
    assert gv._lexical(gv.content_words(text), gv._prepare_source(1, SOURCE, None, _cfg())) < 0.40
    out, rep = await _check(text)
    assert rep["sentences"][0]["supported"] and rep["level"] == "GROUNDED"
    assert out == "Explorers founded museums by collecting orchids in 1860 [1]."


async def test_off_when_disabled():
    _out, rep = await _check("Explorers founded museums by collecting orchids in 1860.", cfg=_cfg(enabled=False))
    assert not rep["sentences"][0]["supported"]


@pytest.mark.parametrize(
    "text",
    [
        "Explorers founded museums by collecting orchids in 1870.",  # another number
        "Explorers founded museums by collecting orchids in 1860 with Mouhot.",  # a name the source lacks
        "Explorers never founded museums by collecting orchids in 1860.",  # negation flipped
        "Explorers founded museums by selling tickets and painting rivers.",  # too few shared stems
    ],
)
async def test_changed_facts_are_not_supported(text):
    _out, rep = await _check(text)
    assert not rep["sentences"][0]["supported"]


async def test_negation_must_match_on_both_sides():
    source = "The explorer founding the museum never collected orchid specimens."
    _out, rep = await _check("Explorers founded museums by collecting orchids.", source=source)
    assert not rep["sentences"][0]["supported"]
    _out, rep = await _check("Explorers founding museums never collected orchids.", source=source)
    assert rep["sentences"][0]["supported"]


async def test_number_words_in_the_source_count():
    source = "The explorer founding the museum collected orchid specimens for three years."
    _out, rep = await _check("Explorers founded museums by collecting orchids for 3 years.", source=source)
    assert rep["sentences"][0]["supported"]


async def test_the_best_single_sentence_must_carry_everything():
    source = "The explorer founding the museum collected orchid specimens. The year was 1860."
    _out, rep = await _check("Explorers founded museums by collecting orchids in 1860.", source=source)
    assert not rep["sentences"][0]["supported"]  # the number is in another sentence


async def test_window_support_is_unchanged():
    _out, rep = await _check("The explorer founding the museum collected orchid specimens in 1860 [1].")
    assert rep["sentences"][0] == {"index": 0, "citations": [1], "supported": True}
