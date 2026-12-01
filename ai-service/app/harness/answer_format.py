"""The format the user asked for (HARNESS.md §9.4): "in one sentence", "under 40 words", "as a table", "5 tips".

Small models often ignore these requests, and each model ignores different ones. So code reads the request
(`detect`), repeats it to the model in one short line (`hint`), and after generation makes the answer comply where
that can be done exactly (`enforce`). What code cannot fix, such as a missing table, is reported by `unmet` and the
turn is generated once more. Patterns and texts live in rules/harness.yaml → answerFormat.
"""

from __future__ import annotations

import re
from typing import Any

from app.harness import style

_NUMBER_WORDS = {
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
}  # fmt: skip
_KEYS = ("yesNo", "oneSentence", "sentences", "maxWords", "bullets", "numbered", "table", "items", "onlyList")

_MD = re.compile(r"[#*\-_>]")  # same word count as the Model Test grader
_ABBREV = re.compile(
    r"(?:\b(?:e\.g|i\.e|etc|vs|dr|mr|mrs|ms|prof|st|no|fig|approx|inc|ltd|jr|sr|a\.m|p\.m|u\.s)|\b[A-Z])\.$",
    re.IGNORECASE,
)
_SENT_END = re.compile(r"(?<=[.!?។៕])[\"'”’)\]]*\s+(?=\S)")
_CITE_ONLY = re.compile(r"^(?:\[\d+(?:\s*,\s*\d+)*\]\s*)+[.!?។]?$")
_ITEM = re.compile(r"^(?:- |\d{1,3}\. )")
_ORDERED = re.compile(r"^\d{1,3}\. ")
_YES_NO = re.compile(r"^\W*(yes|no)\b", re.IGNORECASE)
_FENCE = re.compile(r"^\s*```")


def _is_count(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _number(raw: str | None) -> int | None:
    if not raw:
        return None
    raw = raw.lower()
    return int(raw) if raw.isdigit() else _NUMBER_WORDS.get(raw)


def detect(question: str, r: Any) -> dict[str, Any]:
    """What the question asks the answer to look like. Empty when it asks for nothing special."""
    cfg = r.harness.get("answerFormat") or {}
    if not cfg.get("enabled", True) or not question.strip():
        return {}
    fmt: dict[str, Any] = {}
    for key in _KEYS:
        for p in r.patterns.get(f"answerFormat.{key}", []):
            m = p.search(question)
            if not m:
                continue
            groups = m.groupdict()
            n = _number(groups.get("n"))
            if key in ("sentences", "maxWords", "items") and not n:
                continue
            fmt[key] = n if n else True
            if key == "bullets" and groups.get("exact"):
                fmt["bulletsExact"] = True
            break
    if fmt.get("oneSentence"):
        fmt.pop("sentences", None)
    if _is_count(fmt.get("bullets")):  # "3 bullet points" is also "3 items"
        fmt["items"] = fmt["bullets"]
    return fmt


def hint(fmt: dict[str, Any], r: Any) -> str | None:
    """One line for the end of the user message, e.g. "(Required format: exactly one sentence.)"."""
    cfg = r.harness.get("answerFormat") or {}
    texts: dict[str, str] = cfg.get("hints") or {}
    parts: list[str] = []
    for key in _KEYS:
        if key not in fmt:
            continue
        if key == "items" and _is_count(fmt.get("bullets")):
            continue
        value = fmt[key]
        name = key if _is_count(value) else f"{key}Plain"
        text = texts.get(name) or texts.get(key)
        if text:
            parts.append(text.replace("{n}", str(value)))
    if not parts:
        return None
    return str(cfg.get("hintTemplate") or "(Required format: {parts}.)").replace("{parts}", "; ".join(parts))


# ------------------------------------------------------------------------------------------------------ helpers


def count_words(text: str) -> int:
    return len(_MD.sub(" ", text).split())


def sentences(paragraph: str) -> list[str]:
    """Sentences of one paragraph. "e.g." and initials do not end a sentence; a lone "[1]." joins the one before."""
    out: list[str] = []
    for piece in _SENT_END.split(paragraph.strip()):
        piece = piece.strip()
        if not piece:
            continue
        if out and (_ABBREV.search(out[-1]) or _CITE_ONLY.match(piece)):
            out[-1] = f"{out[-1]} {piece}"
        else:
            out.append(piece)
    return out


def _blocks(text: str) -> list[tuple[str, list[str]]]:
    """(kind, lines) blocks of house-style Markdown: para | list | heading | table | code."""
    blocks: list[tuple[str, list[str]]] = []
    in_code = False
    for line in text.split("\n"):
        if in_code:
            blocks[-1][1].append(line)
            if _FENCE.match(line):
                in_code = False
            continue
        if _FENCE.match(line) and not line.startswith(" "):
            blocks.append(("code", [line]))
            in_code = True
            continue
        if not line.strip():
            if blocks and blocks[-1][0] == "list":
                blocks[-1][1].append(line)  # may be followed by a continuation paragraph of the same list
            else:
                blocks.append(("blank", [line]))
            continue
        if _ITEM.match(line) or (line.startswith(" ") and blocks and blocks[-1][0] == "list"):
            if blocks and blocks[-1][0] == "list":
                blocks[-1][1].append(line)
            else:
                blocks.append(("list", [line]))
        elif line.startswith("#"):
            blocks.append(("heading", [line]))
        elif line.startswith("|"):
            if blocks and blocks[-1][0] == "table":
                blocks[-1][1].append(line)
            else:
                blocks.append(("table", [line]))
        elif blocks and blocks[-1][0] == "para":
            blocks[-1][1].append(line)
        else:
            blocks.append(("para", [line]))
    for kind, lines in blocks:  # blank lines at the end of a list belong to what follows
        if kind == "list":
            while lines and not lines[-1].strip():
                lines.pop()
    return [b for b in blocks if b[0] != "blank"]


def _join(blocks: list[tuple[str, list[str]]]) -> str:
    return "\n\n".join("\n".join(lines) for _, lines in blocks).strip()


def _items(lines: list[str]) -> list[list[str]]:
    """Top-level items of a list block, each with its nested and continuation lines."""
    items: list[list[str]] = []
    for line in lines:
        if _ITEM.match(line):
            items.append([line])
        elif items:
            items[-1].append(line)
    return items


def _prose(text: str) -> str:
    return re.sub(r"\s+", " ", text.replace("  \n", " ")).strip()


def _first_sentences(blocks: list[tuple[str, list[str]]], n: int) -> str | None:
    got: list[str] = []
    for kind, lines in blocks:
        if kind == "heading":
            continue
        if kind == "para":
            got += sentences(_prose("\n".join(lines)))
        elif kind == "list" and not got:  # the answer itself was written as a list item
            got += sentences(_prose(_ITEM.sub("", lines[0])))
            break
        else:
            break
        if len(got) >= n:
            break
    return " ".join(got[:n]) if got else None


def _limit_words(text: str, limit: int) -> str:
    """Whole sentences and list items are kept while they fit; nothing is cut in the middle."""
    if count_words(text) <= limit:
        return text
    kept: list[tuple[str, list[str]]] = []
    used = 0
    for kind, lines in _blocks(text):
        if kind == "para":
            fit: list[str] = []
            for s in sentences(_prose("\n".join(lines))):
                if used + count_words(s) > limit:
                    break
                fit.append(s)
                used += count_words(s)
            if fit:
                kept.append((kind, [" ".join(fit)]))
            if len(fit) < len(sentences(_prose("\n".join(lines)))):
                break
        elif kind == "list":
            fit_items: list[str] = []
            full = True
            for item in _items(lines):
                words = count_words("\n".join(item))
                if used + words > limit:
                    full = False
                    break
                fit_items += item
                used += words
            if fit_items:
                kept.append((kind, fit_items))
            if not full:
                break
        else:
            words = count_words("\n".join(lines))
            if used + words > limit:
                break
            kept.append((kind, lines))
            used += words
    while kept and (kept[-1][0] == "heading" or kept[-1][1][-1].rstrip().endswith((":", "："))):
        kept.pop()
    if not kept:  # even the first sentence is too long: it is still the best short answer there is
        return _first_sentences(_blocks(text), 1) or text
    return _join(kept)


def _single_list(blocks: list[tuple[str, list[str]]]) -> int | None:
    lists = [i for i, (kind, _) in enumerate(blocks) if kind == "list"]
    return lists[0] if len(lists) == 1 else None


def enforce(text: str, fmt: dict[str, Any] | None, style_cfg: dict[str, Any] | None = None) -> str:
    """The answer made to comply with the requested format, where code can do that without inventing words."""
    if not fmt or not text.strip():
        return text
    if fmt.get("yesNo"):
        m = _YES_NO.match(text)
        if m:
            return m.group(1).capitalize() + "."
    blocks = _blocks(text)
    at = _single_list(blocks)
    if at is not None:
        lines = blocks[at][1]
        want_bullets, want_numbers = "bullets" in fmt, "numbered" in fmt
        is_ordered = bool(_ORDERED.match(lines[0]))
        n = fmt.get("items")
        if _is_count(n):
            items = _items(lines)
            if len(items) > n:
                lines = [ln for item in items[:n] for ln in item]
        if want_bullets and is_ordered and not want_numbers:
            lines = [_ORDERED.sub("- ", ln) for ln in lines]
        elif want_numbers and not is_ordered and not want_bullets:
            k = 0
            renumbered = []
            for ln in lines:
                if ln.startswith("- "):
                    k += 1
                    ln = f"{k}. {ln[2:]}"
                renumbered.append(ln)
            lines = renumbered
        while lines and not lines[-1].strip():
            lines.pop()
        blocks[at] = ("list", lines)
        if fmt.get("onlyList"):
            blocks = [blocks[at]]
        text = style.reflow(_join(blocks), style_cfg)
        blocks = _blocks(text)
    n_sent = 1 if fmt.get("oneSentence") else fmt.get("sentences")
    if _is_count(n_sent) and n_sent:
        short = _first_sentences(blocks, n_sent)
        if short:
            text = short
    limit = fmt.get("maxWords")
    if _is_count(limit) and limit > 0:
        text = _limit_words(text, limit)
    return text.strip()


def unmet(text: str, fmt: dict[str, Any] | None, r: Any) -> list[str]:
    """Requested formats the answer still does not have and code cannot produce (a table, a list, enough items)."""
    if not fmt:
        return []
    blocks = _blocks(text)
    kinds = [k for k, _ in blocks]
    texts: dict[str, str] = (r.harness.get("answerFormat") or {}).get("hints") or {}
    missing: list[str] = []
    if fmt.get("table") and "table" not in kinds:
        missing.append(texts.get("table", "a Markdown table"))
    lists = [lines for kind, lines in blocks if kind == "list"]
    if ("bullets" in fmt or "numbered" in fmt) and not lists:
        key = "bullets" if "bullets" in fmt else "numbered"
        value = fmt[key]
        name = key if _is_count(value) else f"{key}Plain"
        missing.append((texts.get(name) or texts.get(key) or "a list").replace("{n}", str(value)))
    n = fmt.get("items")
    if _is_count(n) and len(lists) == 1 and len(_items(lists[0])) < n:
        missing.append((texts.get("items") or "exactly {n} items").replace("{n}", str(n)))
    return missing


def repair_messages(output: str, missing: list[str]) -> list[dict[str, str]]:
    msg = f"Your answer must be written as {' and '.join(missing)}. Rewrite the whole answer in that format."
    return [{"role": "assistant", "content": output[:2000]}, {"role": "user", "content": msg}]
