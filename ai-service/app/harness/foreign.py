"""Text in a third language (not English, not Khmer) — owner QA 2026-12-02: "how tall is the Independence Monument"
quoted a source as saying 20 m, partly in Spanish.

A sentence is foreign when it has at least `minWords` Latin-script words, almost none of them common English words,
and a good share of common words of other languages ("el", "de", "que", "les", "und" …). Web chunks lose their
foreign sentences before they reach the prompt (a chunk with too little English left is dropped), and finalize
removes a foreign sentence from the answer. Code blocks are never touched. Rules: rules/harness.yaml →
language.foreign.
"""

from __future__ import annotations

import re
from typing import Any

from app.rules.models import Rules

_WORD = re.compile(r"[^\W\d_]+", re.UNICODE)
_LATIN = re.compile(r"^[A-Za-zÀ-ÖØ-öø-ÿĀ-ž]+$")
_SPLIT = re.compile(r"(?<=[.!?])\s+")


def _cfg(r: Rules) -> dict[str, Any]:
    return ((r.harness.get("language") or {}).get("foreign")) or {}


def _sets(r: Rules) -> tuple[set[str], set[str]]:
    c = _cfg(r)
    return {str(w).casefold() for w in c.get("englishWords") or []}, {
        str(w).casefold() for w in c.get("otherWords") or []
    }


def is_foreign(sentence: str, r: Rules) -> bool:
    c = _cfg(r)
    if not c.get("enabled", True):
        return False
    words = [w.casefold() for w in _WORD.findall(re.sub(r"\[\d+(?:\s*,\s*\d+)*\]|https?://\S+", " ", sentence))]
    latin = [w for w in words if _LATIN.match(w)]
    if len(latin) < int(c.get("minWords", 6)) or len(latin) < 0.8 * len(words):
        return False  # short, or mostly Khmer / another script (Khmer is handled by the translation path)
    en, other = _sets(r)
    en_share = sum(w in en for w in latin) / len(latin)
    other_share = sum(w in other for w in latin) / len(latin)
    return en_share <= float(c.get("maxEnglishShare", 0.1)) and other_share >= float(c.get("minOtherShare", 0.2))


def strip_text(text: str, r: Rules) -> str:
    """A source text without its foreign sentences (line breaks kept)."""
    out = []
    for line in text.split("\n"):
        parts = [s for s in _SPLIT.split(line) if s.strip()]
        kept = [s for s in parts if not is_foreign(s, r)]
        if len(kept) == len(parts):
            out.append(line)
        elif kept:
            out.append(" ".join(kept))
    return "\n".join(out)


def usable(text: str, r: Rules) -> str | None:
    """The source text to use: foreign sentences removed; None when too little is left (the chunk is dropped)."""
    left = strip_text(text, r)
    if left == text:
        return text
    return left if len(left.split()) >= int(_cfg(r).get("minChunkWordsLeft", 25)) else None


def drop_from_answer(text: str, r: Rules) -> str:
    """Finalize: foreign sentences in the answer are removed (never the whole answer, never code)."""
    lines = text.split("\n")
    out: list[str] = []
    fence = False
    removed = False
    for line in lines:
        if line.lstrip().startswith(("```", "~~~")):
            fence = not fence
            out.append(line)
            continue
        if fence or "`" in line:
            out.append(line)
            continue
        lead = re.match(r"^(\s*(?:[-*+•>]|\d{1,3}[.)])?\s*)", line).group(1)  # type: ignore[union-attr]
        parts = [s for s in _SPLIT.split(line[len(lead) :]) if s.strip()]
        kept = [s for s in parts if not is_foreign(s, r)]
        if len(kept) == len(parts):
            out.append(line)
            continue
        removed = True
        if kept:
            out.append(lead + " ".join(kept))
    if not removed:
        return text
    rest = re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()
    return rest if rest else text
