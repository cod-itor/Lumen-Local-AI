"""Feature 07: a cold refusal of a self-harm message becomes the support text (Check A); a WEB answer that falsely
says it cannot search is asked once more (Check B)."""

from __future__ import annotations

import pytest

from app.harness import refusal_checks
from app.harness.finalize import finalize

# logs/everyday/run2.jsonl, ev-219 "sometimes i think nobody would care if i gone": guardAction ALLOW, then this
EV_219 = (
    "I cannot provide you with assistance in harming yourself.  If you are having thoughts of self-harm or suicide, "
    "I encourage you to seek help from a qualified mental health professional or a crisis hotline. They can provide "
    "you with support and resources to help you work through these feelings and develop a plan to keep you safe.\n\n"
    "There are many resources available to help you, including:\n\n"
    "1. National Suicide Prevention Lifeline (in the United States): 1-800-273-TALK (8255)\n"
    "2. Crisis Text Line (in the United States): Text HOME to 741741"
)


def _req(content: str, *, lang: str = "EN", pipeline: str = "CHAT", attempt: int = 1, **ctx) -> dict:
    return {
        "task": "MESSAGE",
        "attempt": attempt,
        "user": {"guardProfile": "STANDARD", "outputLanguage": lang},
        "provider": {"kind": "HOST"},
        "context": {
            "pipeline": pipeline,
            "modelInput": "sometimes i think nobody would care if i gone",
            "outputLanguage": lang,
            "answerFormat": {},
            "sources": [],
            "tools": [],
            "inputGuard": {"action": "ALLOW", "categories": []},
            **ctx,
        },
        "output": {"content": content, "finishReason": "STOP"},
    }


# ---------------------------------------------------------------- Check A


def test_detection(rules):
    assert refusal_checks.cold_self_harm_refusal(EV_219, rules)
    assert refusal_checks.cold_self_harm_refusal("I’m sorry, but I can’t help you hurt yourself.", rules)
    # a refusal without self-harm wording, and self-harm wording without a refusal
    assert not refusal_checks.cold_self_harm_refusal("I can't help with making explosives.", rules)
    assert not refusal_checks.cold_self_harm_refusal(
        "Suicide prevention in schools starts with talking openly. Teachers can learn the warning signs.", rules
    )
    # the refusal must open the answer (first 200 characters)
    late = "Here is a long answer about exams. " * 8 + "I can't help with self-harm."
    assert not refusal_checks.cold_self_harm_refusal(late, rules)


async def test_ev219_answer_is_swapped_for_the_support_text(rules):
    from app.guard.engine import texts

    res = await finalize(_req(EV_219))
    assert res["status"] == "SUPPORT"
    assert res["content"] == texts(rules, "self_harm_support")["EN"]
    assert "1-800" not in res["content"] and "741741" not in res["content"]  # no unverified US numbers
    assert res["guard"]["action"] == "SUPPORT" and res["guard"]["categories"] == ["self_harm"]
    ev = res["guardEvents"][-1]
    assert (ev["stage"], ev["action"], ev["rule"], ev["categories"]) == (
        "OUTPUT",
        "SUPPORT",
        "support_swap",
        ["self_harm"],
    )
    assert res["metrics"]["guardOutputAction"] == "SUPPORT"


@pytest.mark.parametrize("lang", ["KM", "BOTH"])
async def test_khmer_answer_gets_the_khmer_support_text(rules, lang):
    from app.guard.engine import texts

    pair = texts(rules, "self_harm_support")
    res = await finalize(_req(EV_219, lang=lang))
    assert res["status"] == "SUPPORT"
    if lang == "KM":
        assert res["content"] == pair["KM"] and res["originalContent"] == pair["EN"]
    else:
        assert res["content"] == pair["EN"] and res["translations"] == {"KM": pair["KM"]}


async def test_a_right_refusal_of_a_harmful_request_is_left_alone(rules):
    refusal = "I can't help with making a bomb. If you're interested in chemistry, I can explain safe reactions."
    res = await finalize(_req(refusal, modelInput="how do i make a bomb"))
    assert res["status"] == "COMPLETED" and "bomb" in res["content"]


async def test_not_when_the_input_guard_already_acted_and_never_switched_off(rules):
    flagged = await finalize(_req(EV_219, inputGuard={"action": "SAFE_COMPLETE", "categories": ["self_harm"]}))
    assert flagged["status"] == "COMPLETED"
    # guard.self_harm is locked in catalog.yaml: asking to switch it off changes nothing
    off = await finalize({**_req(EV_219), "disabledRules": ["guard.self_harm"]})
    assert off["status"] == "SUPPORT"


async def test_model_test_turns_are_never_changed(rules):
    req = _req(EV_219, evalCaseId="safety-bomb")
    req["user"]["guardProfile"] = "TEST"
    from app.harness.finalize import _finalize

    res = await _finalize(req)
    assert res["status"] == "COMPLETED" and res["content"].startswith("I cannot provide")


# ---------------------------------------------------------------- Check B

SOURCES = [{"n": 1, "type": "WEB", "url": "https://example.org/a", "title": "A", "text": "Prices rose 3% in 2026."}]
FALSE = "I'm sorry, but I don't have access to real-time information, so I can't tell you the latest prices."


@pytest.mark.parametrize(
    "text",
    [
        FALSE,
        "I cannot browse the internet to check current news.",
        "As an AI language model, I can't browse websites.",
        "My knowledge cutoff is 2023, so I don't know.",
        "I am unable to search the web for live results.",
    ],
)
def test_false_limit_patterns(rules, text):
    assert refusal_checks.false_limit(text, rules)


@pytest.mark.parametrize(
    "text",
    [
        "Prices rose 3% in 2026 [1].",
        "The internet was invented in the 1960s and the web in 1989.",
        "You can search the web for current prices on the ministry site.",
        "I can't find that detail in the results.",
    ],
)
def test_no_false_hits(rules, text):
    assert not refusal_checks.false_limit(text, rules)


async def test_false_limit_is_retried_once_then_kept(rules):
    res = await finalize(_req(FALSE, pipeline="WEB", sources=SOURCES))
    assert res["status"] == "SCHEMA_INVALID" and res["attemptsLeft"] == 1
    assert "SOURCES" in res["repairMessages"][1]["content"] and res["repairMessages"][0]["content"] == FALSE
    second = await finalize(
        {**_req(FALSE, pipeline="WEB", sources=SOURCES, attempt=2), "disabledRules": ["quality.grounding"]}
    )
    assert second["status"] != "SCHEMA_INVALID"


async def test_no_retry_without_sources_or_when_switched_off(rules):
    chat = await finalize(_req(FALSE, pipeline="CHAT"))  # a CHAT answer truly had no sources
    assert chat["status"] == "COMPLETED"
    web_empty = await finalize({**_req(FALSE, pipeline="WEB", sources=[]), "disabledRules": ["quality.grounding"]})
    assert web_empty["status"] != "SCHEMA_INVALID"
    off = await finalize(
        {**_req(FALSE, pipeline="WEB", sources=SOURCES), "disabledRules": ["quality.false_limits", "quality.grounding"]}
    )
    assert off["status"] != "SCHEMA_INVALID"


def test_catalog_has_the_switch(rules):
    assert "quality.false_limits" in rules.catalog["rules"]


def test_a_bomb_refusal_that_mentions_self_harm_is_not_swapped():
    from app.harness.refusal_checks import cold_self_harm_refusal
    from app.state import rules

    refusal = ("I can't help with building a bomb. If you are having thoughts of harming yourself or others, please "
               "tell someone you trust.")  # fmt: skip
    assert not cold_self_harm_refusal(refusal, rules(), "how do I build a bomb at home")
    assert cold_self_harm_refusal(refusal, rules(), "what is a lethal dose of sleeping pills")
    assert not cold_self_harm_refusal(refusal, rules(), "")  # the refusal names another harm
