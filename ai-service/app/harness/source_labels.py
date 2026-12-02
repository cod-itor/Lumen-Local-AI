"""F3c (WEB and RAG answers): prompt labels the model copied into its answer are rewritten.

Small models copy the `<<<SOURCE n | …>>>` headers: "According to **Source 1** [1], …", "**Source 2** [2] says …",
"… [1] (Source 1)", "not stated in the REFERENCE DATA". Only a label next to a [n] citation is touched, the citation
itself and code (fenced or inline) never change. The label pattern and word replacements live in
rules/harness.yaml → style (sourceLabel, promptWords).

Source talk in prose is removed too (style.sourceNarration): "According to the source [1], spring is …" → "Spring
is … [1]", "Additionally, the source states that X" → "Additionally, X". Only an introducer that ends with a comma or
"that" is removed, so the sentence stays whole; a citation inside it moves to the end of the sentence.
"""

from __future__ import annotations

import re
from functools import lru_cache
from typing import Any

from app.harness.sentences import content_words
from app.harness.style import _FENCE_OPEN, _outside_code

_CITE = r"\[\d+(?:\s*,\s*\d+)*\]"
_SPACES = re.compile(r"(?<=\S) {2,}(?=\S)")
_CITE_RX = re.compile(_CITE)
_SENTENCE_START = re.compile(r"(.*[.!?:])?|\s*(?:[-*+•>]|\d{1,3}[.)])", re.S)  # what is left before
_FIRST_LETTER = re.compile(r"^([*_\s]*)(\w)")
_SENTENCE_END = re.compile(r"[.!?](?=[\s*_)\]]|$)")


# words a model puts before a copied label inside brackets: "(according to Source 4)", "(see Source 2)"
_PAREN_INTRO = (
    r"(?:(?i:according\s+to|as\s+(?:stated|mentioned|noted|reported|shown|explained)\s+(?:in|by)|as\s+per|per|"
    r"from|in|see|cf\.?|via|source:|based\s+on|reported\s+(?:in|by)|citing)\s+)?"
)


@lru_cache(maxsize=4)
def _patterns(label: str) -> tuple[re.Pattern[str], ...]:
    lab = rf"(?:the\s+)?{label}"
    inner = rf"\(\s*{_PAREN_INTRO}{lab}(?:\s*(?:,|and|&)\s*{lab})*\s*\)"  # "(Source 1)", "(according to Source 4)"
    return (
        # "[1] (Source 1)" → "[1]"
        re.compile(rf"({_CITE})\s*{inner}"),
        # "(Source 1) [1]", "(according to Source 4) [6]" → the citation alone (it is the one grounding checked)
        re.compile(rf"{inner}\s*(?={_CITE})"),
        # "According to (the) **Source 1** [1]" → "According to the source [1]"
        re.compile(
            rf"\b((?:[Aa]ccording to|[Aa]s stated in|[Aa]s per|[Bb]ased on|[Ii]n|[Ff]rom))\s+{lab}(?=\s*{_CITE})"
        ),
        # "**Source 2** [2] says" → "The source [2] says"
        re.compile(rf"{lab}(?=\s*{_CITE})"),
        # "(according to Source 4)" with no citation next to it → "[4]"
        re.compile(inner),
        # "mentioned in Source 3: …" with no citation next to it → "mentioned in the source [3]: …"
        re.compile(
            rf"\b((?:[Aa]ccording to|[Aa]s stated in|[Aa]s per|[Bb]ased on|[Ii]n|[Ff]rom|[Bb]y))\s+{lab}"
            rf"(?![*_\d])(?!\s*{_CITE})"
        ),
    )


_DIGITS = re.compile(r"\d{1,2}")


def _label_to_cite(m: re.Match[str]) -> str:
    nums = list(dict.fromkeys(_DIGITS.findall(m.group(0))))
    return f" [{', '.join(nums)}]" if nums else ""


def _the_source(m: re.Match[str]) -> str:
    before = m.string[: m.start()].rstrip(" *_")
    start = not before or before[-1] in ".!?:\n" or before.endswith(("-", "•"))
    return "The source" if start else "the source"


def _drop_narration(part: str, patterns: list[re.Pattern[str]]) -> str:
    for p in patterns:
        while m := p.search(part):
            before, after = part[: m.start()], part[m.end() :]
            cites = _CITE_RX.findall(m.group(0))
            if _SENTENCE_START.fullmatch(before.rstrip("*_ ")):
                after = _FIRST_LETTER.sub(lambda x: x.group(1) + x.group(2).upper(), after, count=1)
            if cites:  # the citation moves to the end of the sentence (before its full stop)
                end = _SENTENCE_END.search(after)
                cut = end.start() if end else len(after.rstrip())
                sentence = after[:cut]
                add = " ".join(c for c in cites if c not in sentence)
                if add:
                    after = f"{sentence.rstrip()} {add}{after[cut:]}"
            part = before + after
    return part


_INTRODUCER = r"(according to|as (?:stated|mentioned|noted|explained|described|reported) (?:in|by|on)|based on)"


@lru_cache(maxsize=32)
def _site_pattern(names: tuple[str, ...]) -> re.Pattern[str]:
    alt = "|".join(re.escape(n) for n in sorted(names, key=len, reverse=True))
    return re.compile(
        rf"\b{_INTRODUCER}\s+(?:the\s+)?(?:\*\*|__)?({alt})(?:\*\*|__)?(?:'s)?"
        rf"(?:\s+(?:article|website|site|page|entry))?(?=\s*(?:{_CITE})?\s*,)",
        re.IGNORECASE,
    )


def _name_sources(part: str, sites: dict[str, int]) -> str:
    """ "According to Wikipedia, X" → "According to the source [2], X" (sourceNarration then makes it "X [2]")."""
    if not sites:
        return part

    def repl(m: re.Match[str]) -> str:
        n = sites[m.group(2).lower()]
        cited = re.match(rf"\s*{_CITE}", m.string[m.end() :])
        return f"{m.group(1)} the source" + ("" if cited else f" [{n}]")

    return _site_pattern(tuple(sites)).sub(repl, part)


def _fix(
    part: str,
    label: str,
    words: dict[str, str],
    narration: list[re.Pattern[str]] | None = None,
    sites: dict[str, int] | None = None,
) -> str:
    if not part.strip():
        return part
    out = _name_sources(part, sites or {}) if narration else part
    if label:
        paren_after, paren_before, after_prep, bare, paren_alone, prep_alone = _patterns(label)
        out = paren_after.sub(r"\1", out)
        out = paren_before.sub("", out)
        out = paren_alone.sub(_label_to_cite, out)
        out = prep_alone.sub(lambda m: f"{m.group(1)} the source{_label_to_cite(m)}", out)
        out = after_prep.sub(r"\1 the source", out)
        out = bare.sub(_the_source, out)
    for old, new in sorted(words.items(), key=lambda kv: len(kv[0]), reverse=True):
        out = out.replace(old, new)
    if narration:
        out = _drop_narration(out, narration)
    return _SPACES.sub(" ", out) if out != part else part


def clean(
    text: str,
    style_cfg: dict[str, Any],
    narration: list[re.Pattern[str]] | None = None,
    sources: list[dict[str, Any]] | None = None,
) -> str:
    label = str(style_cfg.get("sourceLabel") or "")
    sites: dict[str, int] = {}  # a source's site name → its number (the first source with that name)
    for src in sources or []:
        name = " ".join(str(src.get("siteName") or "").split())
        if len(name) >= 3 and src.get("n"):
            sites.setdefault(name.lower(), int(src["n"]))
    words = {str(k): str(v) for k, v in (style_cfg.get("promptWords") or {}).items()}
    if not label and not words and not narration:
        return text
    lines = text.split("\n")
    fence: str | None = None
    for i, line in enumerate(lines):
        m = _FENCE_OPEN.match(line)
        if fence is not None:
            if m and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence):
                fence = None
            continue
        if m:
            fence = m.group(1)
            continue
        lines[i] = _outside_code(line, lambda part: _fix(part, label, words, narration, sites))
    return "\n".join(lines)


# --- Source talk: whole sentences about the sources, "- Source 3:" bullets, an appended reference list -------------

_LINE_LEAD = re.compile(r"^(\s*(?:>\s*)?(?:(?:[-*+•]|\d{1,3}[.)])\s+)?)(.*)$", re.S)
_SPLIT = re.compile(r"((?<=[.!?])\s+)")
_SKIP_LINE = re.compile(r"^\s*(?:#{1,6}\s|\||<)")  # headings, table rows, HTML
_ITEM_LEAD = re.compile(r"^\s*(?:[-*+•]|\d{1,3}[.)])?\s*")
_ITEM_SEP = re.compile(r"\s[-|–—·]\s|\.\.\.|…|https?://|www\.")
_CITE_ONLY = re.compile(rf"^(?:\s*{_CITE}\s*(?:,|and)?)+\s*\.?\s*$")
_LETTERS = re.compile(r"[^\w]+")


def _site_words(sources: list[dict[str, Any]]) -> set[str]:
    """Words of the sources' site names ("Cambridge Dictionary", "dictionary.cambridge.org"): naming a site is
    source talk, not a fact."""
    out: set[str] = set()
    for s in sources:
        for w in _LETTERS.split(str(s.get("siteName") or "").lower()):
            if len(w) >= 3 and w not in {"com", "org", "net", "www", "gov", "edu"}:
                out.add(w)
    return out


def _cite_at_end(body: str, cite: str) -> str:
    """Put `cite` before the sentence's last full stop (or at the end)."""
    stripped = body.rstrip()
    end = len(stripped)
    while end and stripped[end - 1] in ".!?*_":
        end -= 1
    return f"{stripped[:end].rstrip()} {cite}{stripped[end:]}{body[len(stripped) :]}"


def _label_lead(line: str, rx: re.Pattern[str]) -> str:
    """ "- Source 3: fact" → "- Fact [3]" (the citation is added when the bullet has none)."""
    m = rx.match(line)
    if not m:
        return line
    rest = line[m.end() :]
    if not rest.strip():
        return line
    rest = _FIRST_LETTER.sub(lambda x: x.group(1) + x.group(2).upper(), rest, count=1)
    if not _CITE_RX.search(rest):
        rest = _cite_at_end(rest, f"[{m.group(2)}]")
    return m.group(1) + rest


def _code_lines(lines: list[str]) -> list[bool]:
    """True for each line inside (or opening/closing) a code fence."""
    out: list[bool] = []
    fence: str | None = None
    for line in lines:
        m = _FENCE_OPEN.match(line)
        if fence is not None:
            out.append(True)
            if m and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence):
                fence = None
            continue
        if m:
            fence = m.group(1)
        out.append(fence is not None)
    return out


def _prose(line: str) -> bool:
    return bool(line.strip()) and not _SKIP_LINE.match(line) and not _FENCE_OPEN.match(line) and "`" not in line


def _talk_only(sentence: str, rest: set[str], pats: list[re.Pattern[str]], talk: set[str]) -> bool:
    if not any(p.search(sentence) for p in pats):
        return False
    words = content_words(_CITE_RX.sub(" ", sentence)) - talk
    return words <= rest


def _drop_sentences(lines: list[str], code: list[bool], pats: list[re.Pattern[str]], talk: set[str]) -> list[str]:
    """Remove the sentences that only talk about the sources (they add no word the rest of the answer lacks)."""
    parts: list[list[str] | None] = []  # per line: [lead, sentence, space, sentence, …] or None (left alone)
    for i, line in enumerate(lines):
        if code[i] or "`" in line or _SKIP_LINE.match(line) or not line.strip():
            parts.append(None)
            continue
        lead, body = _LINE_LEAD.match(line).groups()  # type: ignore[union-attr]
        parts.append([lead, *_SPLIT.split(body)])
    sentences = [(i, j) for i, p in enumerate(parts) if p for j in range(1, len(p), 2) if p[j].strip()]
    drop: set[tuple[int, int]] = set()
    for i, j in sentences:
        sent = parts[i][j]  # type: ignore[index]
        if not any(p.search(sent) for p in pats):
            continue
        others = "\n".join(
            lines[k] if parts[k] is None else " ".join(x for y, x in enumerate(parts[k][1:], 1) if (k, y) != (i, j))
            for k in range(len(lines))
        )
        if _talk_only(sent, content_words(_CITE_RX.sub(" ", others)), pats, talk):
            drop.add((i, j))
    if not drop or len(drop) == len(sentences):  # never remove the whole answer
        return lines
    out: list[str] = []
    gone = False  # the line before was removed: a blank line after it is not doubled
    for i, line in enumerate(lines):
        p = parts[i]
        if p is not None and any(k == i for k, _ in drop):
            kept: list[str] = []
            for j in range(1, len(p), 2):
                if not p[j].strip():
                    continue
                if (i, j) not in drop:
                    kept.append(p[j].strip())
                    continue
                # "… confirm this information, including [1]." — its citations go to the fact before it, when
                # that fact has none
                cites = "".join(f"[{n}]" for c in _CITE_RX.findall(p[j]) for n in re.findall(r"\d+", c))
                if cites and kept and not _CITE_RX.search(kept[-1]):
                    kept[-1] = _cite_at_end(kept[-1], cites)
                elif cites and not kept and out and _prose(out[-1]) and not _CITE_RX.search(out[-1]):
                    out[-1] = _cite_at_end(out[-1], cites)
            if kept:
                out.append(p[0] + " ".join(kept))
            gone = not kept
            continue
        if gone and not line.strip() and (not out or not out[-1].strip()):
            continue
        gone = False
        out.append(line)
    while out and not out[0].strip():
        out.pop(0)
    return out


def _is_reference(line: str, header: re.Pattern[str] | None, names: list[str]) -> str | None:
    """ "HEADER", "NAMED" (an item naming one of the sources), "ITEM" or None, for a line at the end of the answer."""
    if header:
        head, colon, tail = line.replace("**", "").replace("__", "").partition(":")
        if header.match(line) or (colon and header.match(head + ":") and _CITE_ONLY.match(tail)):
            return "HEADER"  # "Sources:", "**References**", "Sources: [1], [3]"
    body = _ITEM_LEAD.sub("", line, count=1).strip()
    if not (re.match(_CITE, body) or re.search(rf"{_CITE}\s*\.?$", body)):
        return None  # an item starts or ends with its number
    if re.search(rf"[.!?]\s*(?:{_CITE})?\s*$", body) and not re.search(r"(\.\.\.|…)\s*$", body):
        return None  # it ends like a sentence: part of the answer
    text = " ".join(_CITE_RX.sub(" ", body).split()).strip(" .").lower()
    if not text or len(text) > 200:
        return None
    if any(text == n or text.startswith(n) or text.endswith(n) for n in names):
        return "NAMED"  # a source's title, or a title ending with its site name ("Canberra - Wikipedia")
    if _ITEM_SEP.search(text):
        return "ITEM"  # "Title - Site": a title, not a sentence
    return None


def _drop_reference_list(
    lines: list[str], code: list[bool], header: re.Pattern[str] | None, names: list[str]
) -> list[str]:
    """Remove a reference list at the end (lines like "[1] Canberra - Wikipedia", an optional "Sources:" header)."""
    i = len(lines)
    items = 0
    named = has_header = False
    while i and not code[i - 1]:
        line = lines[i - 1]
        if not line.strip():
            i -= 1
            continue
        kind = _is_reference(line, header, names)
        if kind in ("ITEM", "NAMED"):
            items += 1
            named = named or kind == "NAMED"
            i -= 1
            continue
        if kind == "HEADER":
            has_header = True
            i -= 1
        break
    if not (has_header or items >= 2 or named):
        return lines
    while i and not lines[i - 1].strip():
        i -= 1
    if not any(x.strip() for x in lines[:i]):
        return lines  # the list is all there is: leave it
    return lines[:i]


_LEAD_CITE = re.compile(rf"^(\s*(?:>\s*)?(?:(?:[-*+•]|\d{{1,3}}[.)])\s+)?)((?:{_CITE}\s*)+)(\S.*)$")


def _cite_to_end(line: str) -> str:
    """ "[1] `android/app/build.gradle.kts`" → "`android/app/build.gradle.kts` [1]": a citation goes at the end of the
    sentence or bullet it supports, never at the start of a line."""
    m = _LEAD_CITE.match(line)
    if not m:
        return line
    lead, cites, rest = m.groups()
    add = "".join(c for c in _CITE_RX.findall(cites) if c not in rest)
    rest = _FIRST_LETTER.sub(lambda x: x.group(1) + x.group(2).upper(), rest, count=1) if lead.strip() else rest
    return lead + (_cite_at_end(rest, add) if add else rest)


def drop_source_talk(
    text: str, patterns: dict[str, list[re.Pattern[str]]], style_cfg: dict[str, Any], sources: list[dict[str, Any]]
) -> str:
    """F3c, WEB and RAG answers: "- Source 3:" bullet leads, sentences that only talk about the sources and an
    appended reference list are removed. Facts and their citations stay; code is never changed; idempotent."""
    lines = text.split("\n")
    code = _code_lines(lines)
    lead = (patterns.get("style.sourceLabelLead") or [None])[0]
    if lead:
        lines = [x if code[i] or "`" in x else _label_lead(x, lead) for i, x in enumerate(lines)]
    pats = patterns.get("style.sourceTalkSentences") or []
    if pats:
        talk = {str(w).lower() for w in style_cfg.get("sourceTalkWords") or []} | _site_words(sources)
        lines = _drop_sentences(lines, code, pats, talk)
        code = _code_lines(lines)
    names = [
        " ".join(str(s.get(k) or "").split()).lower()
        for s in sources
        for k in ("siteName", "title")
        if len(str(s.get(k) or "")) >= 4
    ]
    header = (patterns.get("style.referenceListHeader") or [None])[0]
    lines = _drop_reference_list(lines, code, header, names)
    code = _code_lines(lines)
    lines = [x if code[i] else _cite_to_end(x) for i, x in enumerate(lines)]
    return "\n".join(lines)
