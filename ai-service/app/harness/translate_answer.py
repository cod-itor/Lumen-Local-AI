"""The earlier answer in the other language, by code (owner, 2026-12-02). "in khmer", "ជាភាសាខ្មែរ", "translate it to
Khmer" or "in English" as the whole message, right after an answer: the earlier answer is translated with NLLB (the
answer translation path, with its century / number / name protections) and returned as this turn's answer, sources
and [n] kept. No model call: llama3.2 wrote garbled Khmer itself when it was asked. A Khmer-native model still writes
it. Internal event `answer` (agreed with the backend). Rules: rules/harness.yaml → previousAnswer.translateOnly."""

from __future__ import annotations

from typing import Any

from app.harness import previous_answer as prev_ans
from app.harness.language import detect_language
from app.rules.loader import Rules


def target(text: str, r: Rules) -> str | None:
    """'KM' or 'EN' when the message only asks for the earlier answer in that language."""
    for lang in ("KM", "EN"):
        if any(p.search(text.strip()) for p in r.patterns.get(f"previousAnswer.translateOnly.{lang}", [])):
            return lang
    return None


async def event(
    want: str,
    earlier: str,
    req: dict[str, Any],
    context: dict[str, Any],
    guard_events: list[dict[str, Any]],
    r: Rules,
) -> dict[str, Any]:
    """The `answer` event. `earlier` is the earlier answer as history carries it: its English original when it had one.
    content = the text in `want`, originalContent = the English text when content is a translation."""
    from app import features
    from app.models.translator import available, translate_markdown

    prev = prev_ans.usable(req)
    sources = prev_ans.sources_of(prev)
    text = earlier.strip()
    src = "KM" if detect_language(text, r.harness) in ("KM", "MIXED") else "EN"
    content, original = text, None
    if want != src:
        out = await translate_markdown(text, src, want)  # everyday phrases need no NLLB (language.phrases)
        if not out or not out.strip():  # not installed, or it failed: the fixed note, never model text
            failed = "_failed" if available() else ""
            content, sources = features.translation_note("answer" + failed), []
            context["translationMissing"] = True
        elif want == "KM":
            content, original = out.strip(), text
        else:  # a Khmer answer with no English original (a Khmer-native model wrote it)
            content, original = out.strip(), None
    context["translatedAnswer"] = {"from": src, "to": want}
    context["sources"] = sources
    kinds = {s.get("kind") for s in sources}
    context["pipeline"] = "RAG" if "DOC" in kinds else "WEB" if sources else "CHAT"
    return {
        "content": content,
        "originalContent": original,
        "translations": {},
        "sources": sources,
        "fromMessageId": (prev or {}).get("messageId"),
        "context": context,
        "guardEvents": guard_events,
    }


def text_request(text: str, r: Rules) -> tuple[str, str] | None:
    """("KM" | "EN" | the other language's name, the text to translate) for "translate to khmer: <text>",
    'translate "<text>" into English', "បកប្រែជាភាសាអង់គ្លេស៖ <text>" (rules/harness.yaml → translateText); None
    otherwise. Owner QA 2026-12-02: "translate to khmer: …" was answered in English."""
    cfg = r.harness.get("translateText") or {}
    names = {str(k).casefold(): str(v) for k, v in (cfg.get("languages") or {}).items()}
    for p in r.patterns.get("translateText.patterns", []):
        m = p.search(text.strip())
        if not m:
            continue
        body = (m.group("text") or "").strip().strip("\"“”'")
        lang = (m.group("lang") or "").strip()
        if not body or not lang:
            continue
        return names.get(lang.casefold(), lang.capitalize()), body
    return None


async def text_event(
    want: str, body: str, context: dict[str, Any], guard_events: list[dict[str, Any]], r: Rules
) -> dict[str, Any] | None:
    """The `answer` event for a translate request between Khmer and English: NLLB in code (Markdown-safe, the same
    path as answer translation), no model call. None when the text is already in `want` (the model answers then)."""
    from app import features
    from app.models.translator import available, translate_markdown

    src = "KM" if detect_language(body, r.harness) in ("KM", "MIXED") else "EN"
    if src == want:
        return None
    out = await translate_markdown(body, src, want)  # everyday phrases need no NLLB (language.phrases)
    if not out or not out.strip():  # not installed, or it failed: the fixed note, never model text
        content = features.translation_note("answer" + ("_failed" if available() else ""))
        context["translationMissing"] = True
    else:
        content = out.strip()
    context["translatedText"] = {"from": src, "to": want}
    context["pipeline"] = "CHAT"
    context["outputLanguage"] = want
    return {
        "content": content,
        "originalContent": None,
        "translations": {},
        "sources": [],
        "fromMessageId": None,
        "context": context,
        "guardEvents": guard_events,
    }


def other_note(name: str, output_language: str, r: Rules) -> str:
    """The line under a translation the model made into a language NLLB is not used for here."""
    note = (r.harness.get("translateText") or {}).get("otherNote") or {}
    s = str(note.get("KM" if output_language == "KM" else "EN") or note.get("EN") or "")
    return s.replace("{language}", name)
