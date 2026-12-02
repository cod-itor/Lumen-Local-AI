"""Owner chat 2026-12-02 (chat 02d12bf2, rules-2c30e28a5ab5): the model copied the prompt's example, the page note,
and the reply to the fixed "What should the document be about?" question."""

from __future__ import annotations

import pytest

from app.harness import chat_state
from app.harness import finalize as F
from app.harness import refusal_checks as RC
from app.state import rules as live_rules

SKY = (
    "## Understanding the World Around Us\n\nAs we explore and learn, it's essential to have a solid foundation.\n\n"
    "### Broad Question: How Does the Sky Appear Blue?\n\nThe sky appears blue because **air scatters sunlight**."
)
QUESTION = "spring boot application\n\n(Follow-up from the user: add more information in there)"


def _fin(content: str, attempt: int = 1, **ctx) -> dict:
    return {
        "task": "MESSAGE",
        "attempt": attempt,
        "user": {"guardProfile": "STANDARD"},
        "context": {"pipeline": "CHAT", "answerLanguage": "English", "outputLanguage": "EN", "sources": [],
                    "modelInput": QUESTION, "routing": {"intents": [], "notes": [], "suggestions": []}, **ctx},
        "output": {"content": content, "finishReason": "STOP"},
    }  # fmt: skip


async def test_the_copied_example_is_asked_once_more(rules):
    res = await F.finalize(_fin(SKY))
    assert res["status"] == "SCHEMA_INVALID" and res["attemptsLeft"] == 1
    assert "copied the example" in res["repairMessages"][-1]["content"]


async def test_the_last_attempt_drops_the_scaffold_words(rules):
    res = await F.finalize(_fin(SKY, attempt=2))
    assert res["status"] == "COMPLETED" and "Broad Question" not in res["content"]
    assert "How Does the Sky Appear Blue?" in res["content"]


@pytest.mark.parametrize(
    ("question", "answer"),
    [
        ("why is the sky blue?", "The sky looks blue because of Rayleigh scattering."),
        ("what is a broad question in research?", "A broad question covers a whole field."),
    ],
)
def test_a_question_about_the_example_topic_is_not_a_copy(rules, question, answer):
    assert not RC.copied_example(answer, question, live_rules())


def test_the_chat_example_is_a_skeleton(rules):
    mode = live_rules().mode_for("MESSAGE", "CHAT")
    text = mode.instructions + (mode.example or "")
    assert "sky" not in text.casefold() and "Broad question:" not in text and "<first key point>" in text


async def test_the_page_web_answer_ends_with_the_fixed_line(rules):
    res = await F.finalize(_fin("Spring Boot makes stand-alone apps.", pageWebNote=True))
    assert res["status"] == "COMPLETED"
    assert res["content"].endswith("copy the parts you want into your page._")


def _hist(last: str) -> dict:
    return {"history": [{"role": "user", "content": "create me a document"}, {"role": "assistant", "content": last}]}


ASK = 'What should the document be about? Tell me the topic, for example "a report about rice farming in Cambodia".'


@pytest.mark.parametrize(
    ("msg", "topic"),
    [
        ("spring boot application", "spring boot application"),
        ("Spring Boot.", "Spring Boot"),
        ("rice farming in Cambodia", "rice farming in Cambodia"),
        ("ការដាំស្រូវ", "ការដាំស្រូវ"),
        ("never mind", None),
        ("what is spring boot?", None),
        ("how do I start", None),
        ("tell me more", None),
        ("thanks", None),
    ],
)
def test_the_reply_to_the_fixed_question(rules, msg, topic):
    assert chat_state.answers_ask_about(msg, msg, _hist(ASK), live_rules()) == topic


def test_the_pending_question_holds_for_the_next_message_only(rules):
    later = {
        "history": [*_hist(ASK)["history"], {"role": "user", "content": "x"}, {"role": "assistant", "content": "y"}]
    }
    assert chat_state.answers_ask_about("spring boot application", "", later, live_rules()) is None
