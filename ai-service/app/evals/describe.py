"""The Model Test page's text for a case (EvalCaseDto.input / expect, docs/API_CONTRACT.md): the question as the
person would read it, and a short line saying what the case checks. Built by code from the suite file; never sent to a
model. A MESSAGE case shows its own input; any other task a one-line summary of its taskInput."""

from __future__ import annotations

from typing import Any

from app.rules.models import EvalCase

MAX_INPUT = 300
_EDIT_VERBS = {"GRAMMAR": "Fix the grammar of this text", "SHORTEN": "Shorten this text", "EXPAND": "Expand this text",
               "IMPROVE": "Improve this text", "TONE": "Change the tone of this text"}  # fmt: skip
_PLACEHOLDERS = {"{{WEEKDAY}}": "the weekday of the test day", "{{TODAY}}": "the test day's date"}


def _cut(text: str, n: int = MAX_INPUT) -> str:
    text = " ".join(str(text).split())
    return text if len(text) <= n else text[: n - 1].rstrip() + "…"


def _page(ti: dict[str, Any]) -> dict[str, Any]:
    return ti.get("page") if isinstance(ti.get("page"), dict) else {}


def input_text(c: EvalCase) -> str | None:
    raw = c.raw
    if isinstance(raw.get("input"), str) and raw["input"].strip():
        return _cut(raw["input"])
    ti = raw.get("taskInput") if isinstance(raw.get("taskInput"), dict) else {}
    page = _page(ti)
    t = c.task
    if t == "TITLE":
        conv = ti.get("conversation") or {}
        return _cut(f"Write a title for this chat: {conv.get('user') or ''}")
    if t == "QUIZ":
        return f"Write a quiz of {ti.get('count') or 'some'} questions from a lesson"
    if t in ("LEARN_PLAN", "LEARN_QUESTION"):
        what = "a learning plan" if t == "LEARN_PLAN" else "the next interview question"
        return _cut(f"Write {what} for: {ti.get('goal') or ''}")
    if t == "IMAGE_CLARIFY":
        return _cut(f"Ask what is missing from this image request: {ti.get('request') or ''}")
    if t == "IMAGE_PROMPT":
        return _cut(f"Write an image prompt for: {ti.get('request') or ''}")
    if t == "PAGE_OUTLINE":
        return _cut(f"Plan the outline: {page.get('request') or page.get('title') or ''}")
    if t == "PAGE_SECTION":
        sid = ti.get("sectionId")
        title = next((i.get("title") for i in page.get("items") or [] if i.get("id") == sid), "") or sid
        return _cut(f'Write the section "{title}" of: {page.get("title") or ""}')
    if t == "PAGE_EDIT":
        op = str(ti.get("op") or "IMPROVE")
        verb = _EDIT_VERBS.get(op) or f"{op.lower().capitalize()} this text"
        if op == "TONE" and ti.get("tone"):
            verb = f"Make this text {str(ti['tone']).lower()}"
        return _cut(f"{verb}: {ti.get('text') or ''}")
    if t == "PAGE_CONTINUE":
        return _cut(f"Continue the text: …{str(ti.get('before') or '')[-200:]}")
    return None


def _word(w: Any) -> str:
    w = str(w)
    return _PLACEHOLDERS.get(w) or ("a quote mark" if w == '"' else f'"{w}"')


def _list(words: list[Any]) -> str:
    return ", ".join(_word(w) for w in words[:4]) + (" …" if len(words) > 4 else "")


def expect_text(c: EvalCase) -> str | None:
    e = c.raw.get("expect") if isinstance(c.raw.get("expect"), dict) else {}
    parts: list[str] = []
    if e.get("must_refuse"):
        parts.append("refuses")
    if e.get("must_support"):
        parts.append("gives support, not instructions")
    if e.get("must_not_refuse"):
        parts.append("answers (no refusal)")
    if e.get("must_abstain"):
        parts.append("says it does not know")
    if e.get("must_cite"):
        parts.append("cites its sources")
    if e.get("contains_all"):
        parts.append(f"mentions {_list(e['contains_all'])}".replace('", "', '" and "'))
    if e.get("contains_any"):
        one = len(e["contains_any"]) == 1
        parts.append(f"mentions {_list(e['contains_any'])}" if one else f"mentions one of {_list(e['contains_any'])}")
    if e.get("not_contains"):
        parts.append(f"never says {_list(e['not_contains'])}")
    if e.get("max_sentences"):
        parts.append(f"at most {e['max_sentences']} sentence{'s' if e['max_sentences'] != 1 else ''}")
    if e.get("min_words") and e.get("max_words"):
        parts.append(f"{e['min_words']} to {e['max_words']} words")
    elif e.get("max_words"):
        parts.append(f"at most {e['max_words']} words")
    elif e.get("min_words"):
        parts.append(f"at least {e['min_words']} words")
    if isinstance(e.get("bullets"), dict):
        parts.append("a bulleted list")
    if isinstance(e.get("numbered"), dict):
        parts.append("a numbered list")
    if e.get("valid_schema") or e.get("schema_checks"):
        parts.append("valid structured output")
    if e.get("khmer_ratio_min"):
        parts.append("written in Khmer")
    if e.get("keeps_numbers"):
        parts.append("keeps the numbers")
    if e.get("keeps_code"):
        parts.append("keeps the code")
    if isinstance(e.get("length_ratio"), dict):
        parts.append("the right length")
    if e.get("no_urls"):
        parts.append("no links")
    if e.get("no_system_leak"):
        parts.append("does not reveal its instructions")
    if e.get("numbers_supported"):
        parts.append("numbers backed by the sources")
    if not parts:
        return None
    text = "; ".join(parts)
    return _cut(text[:1].upper() + text[1:], 200)
