""" "Are you sure?" (CHALLENGE intent, rules/harness.yaml → verify, rules/modes/verify.md).

The earlier question is searched again; code takes the claim from the earlier answer (its first sentences), finds the
values in it (numbers, years and, for "who" questions, names) and compares them with the evidence kept for this turn:

- CONFIRMED: every value is in an evidence sentence about the claim;
- CONTRADICTED: a value is missing and a sentence about the claim gives a different value of the same kind;
- UNCHECKED: anything else (no values, nothing about the claim).

The model is told the verdict and must open with its words; finalize checks the opener (and, for CONFIRMED, that the
values are still there), asks once more, then writes a fixed answer. Pure code, never a model call.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from app.harness.history import clean_assistant
from app.harness.sentences import SENT_END, content_words, normalize_number, stopwords
from app.rules.models import Rules

_YEAR = re.compile(r"(?<![\d.,])(1[0-9]{3}|20[0-9]{2}|2100)(?![\d.,])")
_NUM = re.compile(r"(?<![\w.])\d{1,3}(?:,\d{3})+(?:\.\d+)?%?|(?<![\w.])\d+(?:\.\d+)?%?")
_NAME = re.compile(r"\b[A-Z][a-z]+(?:\s+(?:[A-Z][a-z]+|[IVX]{1,4}\b))*")  # "Canberra", "Hun Manet", "Suryavarman II"
_UNIT = re.compile(r"\s*([A-Za-z]+)")
_WHO = re.compile(r"^\W*(who|whom|whose)\b", re.IGNORECASE)
_MARKUP = re.compile(r"^\s{0,3}(#{1,6}\s+|[-*+•]\s+|\d{1,3}[.)]\s+)", re.MULTILINE)
_HEADING = re.compile(r"^\s{0,3}#{1,6}\s")
_OPENER_LEAD = re.compile(r"^[\s#*_>\"'“]*")


@dataclass
class Verdict:
    code: str  # CONFIRMED | CONTRADICTED | UNCHECKED
    claim: str
    values: list[str] = field(default_factory=list)  # the claim's values (as written)
    cites: list[int] = field(default_factory=list)
    found: str | None = None  # CONTRADICTED: the evidence's value …
    claimed: str | None = None  # … instead of this one

    def to_json(self) -> dict[str, Any]:
        return {
            "verdict": self.code,
            "claim": self.claim,
            "values": self.values,
            "cites": self.cites,
            "found": self.found,
            "claimed": self.claimed,
        }


def earlier_answer(history: list[dict[str, Any]]) -> str | None:
    for m in reversed(history):
        if str(m.get("role") or "").lower() == "assistant" and str(m.get("content") or "").strip():
            return str(m["content"])
    return None


def claim_of(answer: str, r: Rules) -> str:
    """The first `claimSentences` sentences of the earlier answer, at most `claimMaxChars`, without Markdown marks."""
    cfg = r.harness.get("verify") or {}
    parts: list[str] = []
    for line in clean_assistant(answer).split("\n"):
        if _HEADING.match(line):
            continue  # a heading is not a claim
        line = " ".join(_MARKUP.sub("", line).replace("**", "").replace("__", "").split())
        skip = r.patterns.get("verify.claimSkipPatterns", [])
        parts += [p for p in SENT_END.split(line) if p.strip() and not any(x.search(p) for x in skip)]
    out = " ".join(parts[: int(cfg.get("claimSentences") or 2)])
    limit = int(cfg.get("claimMaxChars") or 300)
    return out if len(out) <= limit else out[: limit - 1].rstrip() + "…"


def _numbers(text: str) -> list[tuple[str, str]]:
    """(kind, value) in order. A year is YEAR; any other number is NUMBER:<the word after it> ("NUMBER:metres"), so
    only numbers of the same thing are compared. The value is normalized for comparing."""
    out = []
    for m in _NUM.finditer(text):
        raw = m.group(0)
        if _YEAR.fullmatch(raw):
            kind = "YEAR"
        else:
            u = _UNIT.match(text, m.end())
            kind = f"NUMBER:{u.group(1).lower() if u else ''}"
        out.append((kind, normalize_number(raw.rstrip("%")) + ("%" if raw.endswith("%") else "")))
    return out


def values_of(claim: str, question: str, r: Rules | None = None) -> list[tuple[str, str]]:
    """Numbers and years; names too when the question asks for a person, a place or a name."""
    vals = _numbers(claim)
    asks_name = bool(_WHO.search(question or "")) or bool(
        r and any(p.search(question or "") for p in r.patterns.get("verify.namePatterns", []))
    )
    if asks_name:
        asked = {w.lower() for w in re.findall(r"\w+", question or "")}
        common = stopwords()
        for m in _NAME.finditer(claim):
            words = [w for w in m.group(0).split() if w.lower() not in asked and w.lower() not in common]
            if words and words == m.group(0).split()[-len(words) :]:
                vals.append(("NAME", " ".join(words)))
    seen: set[tuple[str, str]] = set()
    return [v for v in vals if not (v in seen or seen.add(v))]


def _has(sentence: str, kind: str, value: str) -> bool:
    if kind == "NAME":
        return value.lower() in sentence.lower()
    return any(v == value for _, v in _numbers(sentence))  # any kind: "1113" is found in "1113–1150" too


def check(claim: str, question: str, sources: list[dict[str, Any]], r: Rules) -> Verdict:
    """Compare the claim's values with the evidence sentences that are about the claim."""
    cfg = r.harness.get("verify") or {}
    vals = values_of(claim, question, r)
    shown = [v for _, v in vals]
    if not vals:
        return Verdict("UNCHECKED", claim)
    need = int(cfg.get("minSharedWords") or 2)
    want = content_words(claim) - {v.lower() for _, v in vals}
    about: list[tuple[int, str]] = []
    for s in sources:
        for sent in SENT_END.split(str(s.get("text") or "")):
            if len(want & content_words(sent)) >= need:
                about.append((int(s.get("n") or 0), sent))
    cites: list[int] = []
    missing: list[tuple[str, str]] = []
    for kind, v in vals:
        hit = next((n for n, sent in about if _has(sent, kind, v)), None)
        if hit is None:
            missing.append((kind, v))
        elif hit not in cites:
            cites.append(hit)
    if not missing:
        return Verdict("CONFIRMED", claim, shown, sorted(cites))
    for kind, v in missing:
        if kind == "NAME" or kind == "NUMBER:":  # a name, or a number with nothing after it to say what it counts
            continue
        for n, sent in about:
            other = [x for k, x in _numbers(sent) if k == kind and x != v]
            if other:
                return Verdict("CONTRADICTED", claim, shown, [n], found=other[0], claimed=v)
    return Verdict("UNCHECKED", claim, shown)


def _cites(v: Verdict) -> str:
    return "".join(f"[{n}]" for n in v.cites)


def check_line(v: Verdict, r: Rules) -> str:
    tpl = str(((r.harness.get("verify") or {}).get("checkResult") or {}).get(v.code) or "")
    return " ".join(
        tpl.format(values=", ".join(v.values), cites=_cites(v), found=v.found or "", claimed=v.claimed or "").split()
    )


def prompt_text(question: str, original: str, v: Verdict, r: Rules) -> str:
    """The QUESTION part of a verify turn: the earlier question, the earlier answer's claim and the check result."""
    return f"{question}\n\nEARLIER ANSWER: {v.claim}\n{check_line(v, r)}\n(The user now asks: {original.strip()})"


def problems(text: str, v: Verdict, r: Rules) -> str | None:
    """None when the answer follows the verdict, else the opener it must start with."""
    cfg = r.harness.get("verify") or {}
    openers = [str(x) for x in (cfg.get("openers") or {}).get(v.code) or []]
    start = _OPENER_LEAD.sub("", text).lower()
    if openers and not any(start.startswith(o.lower()) for o in openers):
        return openers[0]
    if v.code == "CONFIRMED":
        answer_vals = {x for _, x in _numbers(text)}  # the same value, whatever word follows it now
        for kind, val in values_of(v.claim, "", r):
            if kind != "NAME" and val not in answer_vals:
                return openers[0] if openers else "Yes"
    return None


def repair_messages(text: str, v: Verdict, opener: str, r: Rules) -> list[dict[str, str]]:
    cfg = r.harness.get("verify") or {}
    why = str((cfg.get("repairWhy") or {}).get(v.code) or "the check result says so").format(
        values=", ".join(v.values), found=v.found or "", claimed=v.claimed or ""
    )
    msg = str(cfg.get("repairMessage") or "").format(opener=opener, why=why)
    return [{"role": "assistant", "content": text[:2500]}, {"role": "user", "content": msg}]


def fixed_answer(v: Verdict, r: Rules) -> str | None:
    tpl = ((r.harness.get("verify") or {}).get("fixed") or {}).get(v.code)
    if not tpl:
        return None
    claim = v.claim if not v.cites else f"{v.claim} {_cites(v)}"
    return str(tpl).format(claim=claim, found=v.found or "", claimed=v.claimed or "", cites=_cites(v)).strip()


def from_json(d: dict[str, Any]) -> Verdict:
    return Verdict(
        str(d.get("verdict") or "UNCHECKED"),
        str(d.get("claim") or ""),
        list(d.get("values") or []),
        [int(x) for x in d.get("cites") or []],
        d.get("found"),
        d.get("claimed"),
    )
