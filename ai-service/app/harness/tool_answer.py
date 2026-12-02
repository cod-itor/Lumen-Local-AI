"""Tool-only answers by code (owner 2026-12-02). A message that asks for nothing but what the calculator, the unit
converter or the date tool worked out ("5 miles in km", "១២៥ គុណ ៤", "what day is 15 January 2026?") is answered from a
template in rules, in English and Khmer, with no model call: llama3.2 gave "5 miles in km" a "## Distance Conversion"
heading, and the stored English text of a Khmer calculation was "Four equals 125/12…" while the shown line was right.
Internal event `answer` (as the translate-only answer). Rules: rules/harness.yaml → tools.answerOnly.

When the message asks for more ("…and explain how"), the model still answers; finalize then removes headings and any
sentence that restates the calculation with a different result (`drop_contradictions`), and F12 adds the exact result.
"""

from __future__ import annotations

import re
from typing import Any

from app.harness.digits import ASCII_TO_KHMER, to_ascii
from app.harness.tools import calculation_only
from app.rules.loader import Rules

_NUMBER = re.compile(r"\d+(?:[.,]\d+)*")
_WORD = re.compile(r"[^\W\d_]+(?:['’][^\W\d_]+)?")
_LONG_DATE = re.compile(r"(\d{1,2}) ([A-Z][a-z]+) (\d{4})")
_NOW = "Current date and time"
_WEEKDAY = re.compile(r"^Day of the week for (.+)$")
_UNTIL = re.compile(r"^Days from today \((.+)\) to (.+)$")
_BETWEEN = re.compile(r"^Days between (.+) and (.+)$")


def cfg(r: Rules) -> dict[str, Any]:
    return (r.harness.get("tools") or {}).get("answerOnly") or {}


def _unit_words(r: Rules) -> set[str]:
    u = (r.harness.get("tools") or {}).get("units") or {}
    words: set[str] = set()
    for group in (u.get("groups") or {}).values():
        for unit in group.values():
            for name in unit.get("names") or []:
                words |= {w.casefold() for w in _WORD.findall(str(name))}
    for key in ("connectors", "howManyLead", "howManyJoin"):
        for phrase in u.get(key) or []:
            words |= {w.casefold() for w in _WORD.findall(str(phrase))}
    return words


def is_tool_only(original: str, model_input: str, tools: list[dict[str, Any]], r: Rules) -> bool:
    """Nothing is left of the message once the tool's own words are taken out: numbers, unit names and connectors,
    month and weekday names, tools.answerOnly.words and web.skip.mathFillerWords. A Khmer message is read through its
    English pivot (and the calculator's own Khmer check)."""
    if not tools or not cfg(r).get("templates"):
        return False
    kinds = {t.get("tool") for t in tools}
    if kinds == {"CALCULATOR"} and calculation_only(original, tools, r.harness):
        return True
    if "CALCULATOR" in kinds and not calculation_only(original, tools, r.harness):
        text = model_input
    else:
        text = model_input if re.search(r"[ក-៿]", original) else original
    if "DATETIME" in kinds and not _datetime_rows(tools):
        return False
    if kinds == {"UNIT"} and re.search(r"[\u1780-\u17ff]", original) and _khmer_unit_only(original, r):
        return True
    for t in tools:  # the calculator's input is the user's own expression (a unit's is shortened: "5 mi")
        if t.get("tool") == "CALCULATOR":
            text = text.replace(str(t.get("input") or ""), " ")
    filler = {str(w).casefold() for w in cfg(r).get("words") or []}
    filler |= {str(w).casefold() for w in ((r.harness.get("web") or {}).get("skip") or {}).get("mathFillerWords") or []}
    if "UNIT" in kinds:
        filler |= _unit_words(r)
    left = [w for w in _WORD.findall(_NUMBER.sub(" ", text).casefold()) if w not in filler]
    return not left


def _khmer_unit_only(original: str, r: Rules) -> bool:
    """A Khmer conversion question ("៥ គីឡូម៉ែត្រ ស្មើនឹងប៉ុន្មានម៉ែត្រ"): written without spaces, so the unit names,
    connectors and the calculator's Khmer filler words are removed as text, longest first; no Khmer letter is left."""
    u = (r.harness.get("tools") or {}).get("units") or {}
    calc = (r.harness.get("tools") or {}).get("calculator") or {}
    words = [str(n) for g in (u.get("groups") or {}).values() for unit in g.values() for n in unit.get("names") or []]
    for key in ("connectors", "howManyLead", "howManyJoin"):
        words += [str(w) for w in u.get(key) or []]
    words += [str(w) for w in (calc.get("cues") or []) + (calc.get("fillerWords") or [])]
    text = original
    for w in sorted({w for w in words if re.search(r"[\u1780-\u17ff]", w)}, key=len, reverse=True):
        text = text.replace(w, " ")
    return not re.search(r"[\u1780-\u17d3\u17dd]", text)  # Khmer letters and signs, not digits or ។


def _datetime_rows(tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The date rows the question is about: the specific ones, else the current date and time."""
    rows = [t for t in tools if t.get("tool") == "DATETIME"]
    specific = [t for t in rows if t.get("input") != _NOW]
    counts = [t for t in specific if _UNTIL.match(str(t.get("input"))) or _BETWEEN.match(str(t.get("input")))]
    return counts or specific or rows  # "how many days until …" is answered with the count, not the weekday too


def _km_digits(s: str) -> str:
    return s.translate(ASCII_TO_KHMER)


def _date(text: str, lang: str, c: dict[str, Any]) -> str:
    if lang != "KM":
        return text
    months = c.get("khmerMonths") or {}
    days = c.get("khmerWeekdays") or {}
    for en, km in {**months, **days}.items():
        text = re.sub(rf"\b{re.escape(str(en))}\b", str(km), text)
    return _km_digits(text)


_SYMBOL = {"*": "×", "/": "÷", "+": "+", "-": "−"}


def _english_expression(expr: str, ops: dict[str, list[str]]) -> str:
    """The English line of a Khmer expression: digits 0-9 and the operator words as symbols ("១២៥ គុណ ៤" → "125 × 4")."""
    out = to_ascii(expr)
    for op, words in ops.items():
        for w in sorted(words or [], key=len, reverse=True):
            out = out.replace(str(w), _SYMBOL.get(op, op))
    return re.sub(r"\s+", " ", out).strip()


def _line(t: dict[str, Any], lang: str, c: dict[str, Any], ops: dict[str, list[str]]) -> str | None:
    tpl = c.get("templates") or {}
    tool, inp, out = str(t.get("tool")), str(t.get("input") or ""), str(t.get("output") or "")

    def fill(key: str, **values: str) -> str | None:
        pattern = (tpl.get(key) or {}).get(lang)
        if not pattern:
            return None
        for k, v in values.items():
            pattern = pattern.replace("{" + k + "}", v)
        return pattern

    if tool in ("CALCULATOR", "UNIT"):
        if lang == "EN":
            inp = _english_expression(inp, ops)
        elif tool == "UNIT":
            inp = _km_digits(inp)
        return fill(tool, input=inp, output=_km_digits(out) if lang == "KM" else out)
    if inp == _NOW:
        return fill("NOW", output=_date(out, lang, c))
    if m := _WEEKDAY.match(inp):
        return fill("WEEKDAY", date=_date(m.group(1), lang, c), weekday=_date(out, lang, c))
    if m := _UNTIL.match(inp):
        n = _km_digits(out) if lang == "KM" else out
        return fill("UNTIL", today=_date(m.group(1), lang, c), date=_date(m.group(2), lang, c), n=n)
    if m := _BETWEEN.match(inp):
        n = _km_digits(out) if lang == "KM" else out
        return fill("BETWEEN", a=_date(m.group(1), lang, c), b=_date(m.group(2), lang, c), n=n)
    return None


def text(tools: list[dict[str, Any]], lang: str, r: Rules) -> str | None:
    """The answer in `lang` (EN | KM), one line per result; None when a template is missing."""
    c = cfg(r)
    ops = ((r.harness.get("tools") or {}).get("calculator") or {}).get("operators") or {}
    rows = [t for t in tools if t.get("tool") != "DATETIME"] + _datetime_rows(tools)
    lines = [_line(t, lang, c, ops) for t in rows]
    if not lines or any(x is None for x in lines):
        return None
    return "\n\n".join(x for x in lines if x)


def event(
    tools: list[dict[str, Any]],
    output_language: str,
    context: dict[str, Any],
    guard_events: list[dict[str, Any]],
    r: Rules,
) -> dict[str, Any] | None:
    """The `answer` event of a tool-only turn, or None when the templates cannot write it (the model answers then)."""
    en = text(tools, "EN", r)
    if en is None:
        return None
    km = text(tools, "KM", r) if output_language in ("KM", "BOTH") else None
    if output_language in ("KM", "BOTH") and km is None:
        return None
    content, original, translations = en, None, {}
    if output_language == "KM":
        content, original = km, en
    elif output_language == "BOTH":
        translations = {"KM": km}
    context["toolAnswer"] = True
    context["pipeline"] = "CHAT"
    return {
        "content": content,
        "originalContent": original,
        "translations": translations,
        "sources": [],
        "fromMessageId": None,
        "context": context,
        "guardEvents": guard_events,
    }


def drop_contradictions(answer: str, tools: list[dict[str, Any]]) -> str:
    """A sentence that restates a calculation or conversion (all its input numbers) with another result is removed:
    the model may explain, never disagree with the tool. Code blocks are not touched."""
    checks = []
    for t in tools:
        if t.get("tool") not in ("CALCULATOR", "UNIT"):
            continue
        ins = {n.replace(",", "") for n in _NUMBER.findall(to_ascii(str(t.get("input") or "")))}
        res = str(t.get("output") or "").split(" ", 1)[0].replace(",", "")
        if ins and re.fullmatch(r"-?\d+(\.\d+)?", res):
            checks.append((ins, float(res)))
    if not checks:
        return answer

    def agrees(n: str, ins: set[str], res: float) -> bool:
        if n in ins:
            return True
        try:
            v = float(n)
        except ValueError:
            return True
        return abs(v - res) <= max(abs(res) * 0.01, 0.005)  # a rounded result is the same result

    out, fence = [], False
    for ln in answer.split("\n"):
        if ln.lstrip().startswith(("```", "~~~")):
            fence = not fence
        if fence or not ln.strip():
            out.append(ln)
            continue
        kept = []
        for s in re.split(r"(?<=[.!?])\s+", ln):
            nums = [n.replace(",", "") for n in _NUMBER.findall(to_ascii(s))]
            bad = any(ins <= set(nums) and any(not agrees(n, ins, res) for n in nums) for ins, res in checks)
            if not bad:
                kept.append(s)
        if kept:
            out.append(" ".join(kept))
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()
