"""Follow-up messages and per-turn answer language (rules/harness.yaml → router). Pure code, never calls a model."""

from __future__ import annotations

from typing import Any

from app.rules.models import Rules


def is_follow_up(text: str, r: Rules) -> bool:
    return any(p.search(text.strip()) for p in r.patterns.get("router.followUpPatterns", []))


def points_back(text: str, r: Rules) -> bool:
    """A message about the earlier answer, not a new question: a follow-up ("tell me more", "answer in Khmer") or a
    rewrite / reformat request the web skip rule treats as pointing back ("make it shorter", "as a table")."""
    from app.harness.router import POINTING_BACK

    t = text.strip()
    return (
        is_follow_up(t, r)
        or any(p.search(t) for p in r.patterns.get("web.skip", []))
        or any(p.search(t) for i in POINTING_BACK for p in r.patterns.get(f"router.{i}", []))
    )


def topic(history: list[dict[str, Any]], previous: str | None, r: Rules) -> str | None:
    """The last earlier user message that is a real question (not itself a follow-up), newest first."""
    users = [str(m.get("content") or "") for m in history if str(m.get("role") or "").lower() == "user"]
    if previous and (not users or users[-1].strip() != previous.strip()):
        users.append(previous)
    from app.web.evidence import continuation, continues, resolve

    about_user = r.patterns.get("router.conversation.recallPatterns", [])  # "my name is Dara" is not a topic
    real = [
        t.strip() for t in users if t.strip() and not points_back(t, r) and not any(p.search(t) for p in about_user)
    ]
    if not real:
        return None
    start = len(real) - 1  # "prime minister of cambodia" → "how old is he" → "who was his wife": resolve the chain
    while start > 0 and continues(real[start], r):
        start -= 1
    out = real[start]
    for t in real[start + 1 :]:
        if continuation(t, r) != "PRONOUN":  # "and germany?", "right now" change the question; "how old is he" asks
            out = resolve(out, t, r)  # something else about the same subject, so the next one starts from it again
    return out


def turn_output_language(
    original: str, input_language: str, setting: str, r: Rules, follow_up_of: str | None = None
) -> str:
    """Language asked for in the message wins; then Khmer input (or a follow-up of a Khmer question, or of a
    question that asked for Khmer) → Khmer; else the setting."""
    if any(p.search(original) for p in r.patterns.get("router.answerInEnglishPatterns", [])):
        return "EN"
    if any(p.search(original) for p in r.patterns.get("router.answerInKhmerPatterns", [])):
        return "KM"
    if (
        follow_up_of is not None
        and setting == "EN"
        and (
            any(p.search(follow_up_of) for p in r.patterns.get("router.answerInKhmerPatterns", []))
            or any("\u1780" <= c <= "\u17ff" for c in follow_up_of)
        )
    ):
        return "KM"
    if input_language == "KM" and (r.harness.get("router") or {}).get("khmerInputAnswersInKhmer"):
        return "KM" if setting != "BOTH" else "BOTH"
    return setting


def strip_language_request(text: str, r: Rules) -> str:
    """'What is an animal, answer in Khmer' → 'What is an animal' (rules/harness.yaml → router.languageRequestStrip)."""
    for p in r.patterns.get("router.languageRequestStrip", []):
        text = p.sub("", text)
    return text.strip(" ,.;:-")
