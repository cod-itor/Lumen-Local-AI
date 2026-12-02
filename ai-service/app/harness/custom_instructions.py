"""Custom instructions (Settings → "About me", "How to answer"; prepare `user.customInstructions`). Untrusted text from
the person, used in MESSAGE turns only:

1. guarded once (input guard and injection patterns, as the person's own message): a blocked or injection-flagged
   text is not used at all;
2. a sentence that tries to change a harness rule (safety, citations, links, the answer language, "ignore your rules")
   is removed, the rest is kept;
3. each field is cut to `maxTokensPerField` and written as one line, block markers broken (pages.neutral);
4. the block goes AFTER the rules in the system message, under a header that says the rules win, and is dropped first
   when the prompt is tight (prompt_builder, `minFreeTokens`).
The turn's context reports what happened: context.customInstructions = {used, reason, removed}.
Rules: rules/harness.yaml → customInstructions; switch quality.custom_instructions."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from app.harness.budget import est_tokens
from app.rules.loader import Rules

FIELDS = ("aboutMe", "howToAnswer")
MAX_CHARS = 1500  # API_CONTRACT: each field at most 1500 characters
_SENTENCES = re.compile(r"(?<=[.!?។])\s+|\n+")


@dataclass
class Prepared:
    block: str | None  # the labelled block for the system message, or None
    report: dict[str, Any]  # context.customInstructions
    echo: list[str] | None = None  # context.prefsEcho: hashed word runs of the used text (strip_echo), never the text
    format: dict[str, Any] | None = None  # what "How to answer" asks the answer to look like (answer_format keys)


def answer_format_of(text: str, r: Rules) -> dict[str, Any]:
    """The format "How to answer" asks for, as answer_format keys (owner 2026-12-02: "Answer in three short bullet
    points." came back with headings and 6 bullets): answer_format.detect, plus customInstructions.format →
    `short` (a word limit) and `noHeadings`. A list asked for here is the whole shape: its lists are merged into one and
    headings are dropped (`fromPreferences`)."""
    from app.harness import answer_format

    fmt = answer_format.detect(text, r)
    fcfg = cfg(r).get("format") or {}  # shortMaxWords; patterns compiled as customInstructions.format.<key>
    if any(p.search(text) for p in r.patterns.get("customInstructions.format.short", [])):
        if not any(k in fmt for k in ("maxWords", "sentences", "oneSentence", "yesNo")):
            fmt["maxWords"] = int(fcfg.get("shortMaxWords") or 120)
    if any(p.search(text) for p in r.patterns.get("customInstructions.format.noHeadings", [])):
        fmt["noHeadings"] = True
    if any(k in fmt for k in ("bullets", "numbered", "items")):
        fmt["noHeadings"] = True
        fmt["mergeLists"] = True
    if fmt:
        fmt["fromPreferences"] = True
    return fmt


def cfg(r: Rules) -> dict[str, Any]:
    return r.harness.get("customInstructions") or {}


def _fields(user: dict[str, Any]) -> dict[str, str]:
    ci = user.get("customInstructions")
    if not isinstance(ci, dict):
        return {}
    out = {}
    for k in FIELDS:
        v = ci.get(k)
        if isinstance(v, str) and v.strip():
            out[k] = v.strip()[:MAX_CHARS]
    return out


def _drop_conflicts(text: str, r: Rules) -> tuple[str, int]:
    pats = r.patterns.get("customInstructions.conflicts", [])
    kept, removed = [], 0
    for s in _SENTENCES.split(text):
        if not s.strip():
            continue
        if any(p.search(s) for p in pats):
            removed += 1
        else:
            kept.append(s.strip())
    return " ".join(kept), removed


def _cut(text: str, max_tokens: int, harness: dict[str, Any]) -> str:
    while text and est_tokens(text, harness) > max_tokens:
        n = int(len(text) * 0.85)
        space = text.rfind(" ", 0, n)
        text = text[: space if space > n // 2 else n].rstrip(" ,;:")
    return text


async def prepare(
    user: dict[str, Any], r: Rules, guard_profile: str, guard_off: frozenset[str], *, switched_off: bool
) -> Prepared:
    fields = _fields(user)
    if not fields:
        return Prepared(None, {"used": False, "reason": "NONE"})
    if switched_off:
        return Prepared(None, {"used": False, "reason": "SWITCHED_OFF"})
    if not cfg(r).get("conflictPatterns"):  # rules without the block (older rules files): never unfiltered text
        return Prepared(None, {"used": False, "reason": "NOT_CONFIGURED"})
    from app.guard.engine import check_input
    from app.harness.pages import one_line

    whole = "\n".join(fields.values())
    d = await check_input(r, whole, whole, guard_profile, off=guard_off)
    if d.action in ("BLOCK", "SUPPORT"):
        return Prepared(None, {"used": False, "reason": "BLOCKED", "categories": d.categories})
    if d.injection_suspected:
        return Prepared(None, {"used": False, "reason": "INJECTION"})
    c = cfg(r)
    labels = c.get("labels") or {}
    max_tokens = int(c.get("maxTokensPerField", 200))
    lines, removed = [], 0
    fmt: dict[str, Any] = {}
    for k, v in fields.items():
        text, n = _drop_conflicts(v, r)
        removed += n
        if k == "howToAnswer" and text:
            fmt = answer_format_of(text, r)
        text = one_line(_cut(text, max_tokens, r.harness), MAX_CHARS)
        if text:
            lines.append(f"{labels.get(k) or k}: {text}")
    if not lines:
        return Prepared(None, {"used": False, "reason": "ALL_REMOVED", "removed": removed})
    header = str(c.get("header") or "THE PERSON'S PREFERENCES (the rules above always win):")
    block = header + "\n" + "\n".join(lines)
    used = " ".join(ln.split(": ", 1)[-1] for ln in lines)
    return Prepared(
        block, {"used": True, "reason": "USED", "removed": removed}, format=fmt or None, echo=shingles(used, r)
    )


def _words(text: str) -> list[str]:
    return re.findall(r"[\w\u1780-\u17ff]+", text.casefold())


def shingles(text: str, r: Rules) -> list[str]:
    """Hashes of every run of echo.runWords words of the used preferences: finalize finds a copied run without the
    turn context holding the person's text."""
    import hashlib

    n = int((cfg(r).get("echo") or {}).get("runWords", 6))
    w = _words(text)
    runs = {" ".join(w[i : i + n]) for i in range(max(0, len(w) - n + 1))}
    return sorted(hashlib.sha256(x.encode()).hexdigest()[:12] for x in runs)[:400]


def strip_echo(text: str, echo: list[str] | None, r: Rules) -> tuple[str, int]:
    """The preferences block is never repeated in an answer (QA 3: a report opened with "**User's Preferences:** The
    user is a grade 10 student…"). A line that carries a preferences label (customInstructions.echo.labelPatterns) or
    copies a run of echo.runWords words of the person's text is removed. Returns (text, lines removed)."""
    import hashlib

    ecfg = cfg(r).get("echo") or {}
    labels = r.patterns.get("customInstructions.echoLabels", [])
    n = int(ecfg.get("runWords", 6))
    have = set(echo or [])
    if not have and not labels:
        return text, 0
    out, removed = [], 0
    for line in text.split("\n"):
        w = _words(line)
        copied = any(
            hashlib.sha256(" ".join(w[i : i + n]).encode()).hexdigest()[:12] in have
            for i in range(max(0, len(w) - n + 1))
        )
        if line.strip() and (copied or any(p.search(line) for p in labels)):
            removed += 1
            continue
        out.append(line)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip(), removed
