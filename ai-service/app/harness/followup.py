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


def _chain(history: list[dict[str, Any]], previous: str | None, r: Rules) -> tuple[list[tuple[int, str]], int]:
    """The real questions of the chat as (history index, text), oldest first, and where the current topic's chain
    starts in that list (-1: none)."""
    from app.harness import chat_state, pages
    from app.web.evidence import continues

    users = [
        (i, str(m.get("content") or "")) for i, m in enumerate(history) if str(m.get("role") or "").lower() == "user"
    ]
    if previous and (not users or users[-1][1].strip() != previous.strip()):
        users.append((len(history), previous))
    about_user = r.patterns.get("router.conversation.recallPatterns", [])  # "my name is Dara" is not a topic

    def is_real(t: str) -> bool:
        """A question with a subject: not a follow-up, not about the person, not thanks, not "put it in the
        document" or "add more in there" (owner 2026-12-02: "put it in the document" became the next turn's topic)."""
        return not (
            points_back(t, r)
            or any(p.search(t) for p in about_user)
            or chat_state.not_follow_up(t, r)
            or (chat_state.continues_topic(t, t, r) and not continues(t, r))  # "right now" still extends the chain
            or pages.from_answer_request(t, t, r)
            or any(p.search(t) for p in r.patterns.get("pages.intent.webResearch", []))
        )

    real = [(i, t.strip()) for i, t in users if t.strip() and is_real(t)]
    if not real:
        return [], -1
    start = len(real) - 1  # "prime minister of cambodia" → "how old is he" → "who was his wife": resolve the chain
    while (
        start > 0
        and continues(real[start][1], r)
        and not names_earlier(real[start][1], [t for _, t in real[: start - 1]], real[start - 1][1], r)
    ):
        start -= 1
    return real, start


def names_earlier(text: str, earlier: list[str], current: str | None, r: Rules) -> bool:
    """ "back to java, who created it?" after a Python question: the message names a subject of an earlier topic that
    the current one does not have, so it returns to that topic instead of continuing the current one."""
    from app.harness import chat_state

    subject = {w.casefold() for w in chat_state.own_subject(text, r) if len(w) >= 3}
    if not subject or not earlier:
        return False

    def words(t: str) -> set[str]:
        return {w.casefold() for w in chat_state.own_subject(t, r)}

    cur = words(current or "")
    return any(subject & (words(e) - cur) for e in earlier)


def topic(history: list[dict[str, Any]], previous: str | None, r: Rules) -> str | None:
    """The last earlier user message that is a real question (not itself a follow-up), newest first."""
    from app.web.evidence import continuation, resolve

    real, start = _chain(history, previous, r)
    if not real:
        return None
    out = real[start][1]
    for _, t in real[start + 1 :]:
        if continuation(t, r) != "PRONOUN":  # "and germany?", "right now" change the question; "how old is he" asks
            out = resolve(out, t, r)  # something else about the same subject, so the next one starts from it again
    return out


def topic_start(history: list[dict[str, Any]], previous: str | None, r: Rules) -> int:
    """The history index where the current topic began: earlier messages belong to another topic and are not sent
    with a follow-up (owner 2026-12-02: no earlier topic's facts after a topic change)."""
    real, start = _chain(history, previous, r)
    return real[start][0] if real and real[start][0] < len(history) else 0


def all_real(history: list[dict[str, Any]], r: Rules) -> list[str]:
    return [t for _, t in _chain(history, None, r)[0]]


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
