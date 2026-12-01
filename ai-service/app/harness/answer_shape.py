"""The default shape of an answer to a broad question (HARNESS.md §9.5, rules/harness.yaml → answerShape).

"what is spring", "explain photosynthesis", "how does a vaccine work", "compare X and Y" in CHAT and WEB: one or two
sentences that answer, then the body organised for scanning (## headings, bullets with a bold key term), an optional
one-line takeaway. Prepare adds a one-line hint after the user's text; finalize asks the model once more when a long
answer came back as plain paragraphs. Pure code, never a model call.
"""

from __future__ import annotations

import re
from typing import Any

from app.rules.models import Rules

_LIST = re.compile(r"^\s{0,6}([-*+•]|\d{1,3}[.)])\s+\S", re.M)
_HEADING = re.compile(r"^\s{0,3}#{1,6}\s+\S", re.M)
_FENCE = re.compile(r"^\s{0,3}(`{3,}|~{3,}).*?^\s{0,3}\1", re.M | re.S)
_WORD = re.compile(r"\w+(?:['’]\w+)*")


def is_broad(
    question: str,
    r: Rules,
    *,
    task: str,
    pipeline: str,
    wanted_format: dict[str, Any] | None,
    intents: list[str],
    tools: list[Any],
    answer_length: str | None,
) -> bool:
    """A broad question that gets the default shape. Never with a format the user asked for, a calculation, small
    talk, answer length SHORT, or a narrow question (one fact, a current value, a word question)."""
    cfg = r.harness.get("answerShape") or {}
    if not cfg.get("enabled") or task != "MESSAGE" or pipeline not in ("CHAT", "WEB"):
        return False
    if wanted_format or tools or str(answer_length or "NORMAL").upper() == "SHORT":
        return False
    if set(intents) & set(cfg.get("skipIntents") or []):
        return False
    q = question.strip()
    if not q or len(q) > 300:
        return False
    if any(p.search(q) for p in r.patterns.get("answerShape.narrow", [])):
        return False
    return any(p.search(q) for p in r.patterns.get("answerShape.broad", []))


def hint(r: Rules, answer_length: str | None) -> str | None:
    """The line after the user's text. The 150–300 words go only with the default length: the owner's length setting
    (DETAILED) wins."""
    cfg = r.harness.get("answerShape") or {}
    key = "hint" if str(answer_length or "NORMAL").upper() == "NORMAL" else "hintNoLength"
    return str(cfg.get(key) or cfg.get("hint") or "") or None


def drop_labels(text: str, r: Rules) -> str:
    """ "One-line takeaway: Spring is …" → "Spring is …" (the hint's own words copied as a label)."""
    patterns = r.patterns.get("answerShape.dropLabels", [])
    lines = text.split("\n")
    for i, line in enumerate(lines):
        for p in patterns:
            m = p.match(line)
            if m and line[m.end() :].strip():  # a label alone on its line is left (it may be a heading)
                rest = line[m.end() :]
                lines[i] = rest[:1].upper() + rest[1:]
                break
    return "\n".join(lines)


_ITEM = re.compile(r"^\s{0,6}(?:[-*+•]|\d{1,3}[.)])\s+(.*)$")
_HEAD_LEVEL = re.compile(r"^\s{0,3}(#{1,6})\s+\S")
_FENCE_LINE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")
_BOLD_LABEL = re.compile(r"^\s*(\*\*|__)[^*_\n]{1,60}?(\*\*|__)\s*[:\-–—]?\s*")  # "**Photosynthesis:** …"
_CITE = re.compile(r"\[\d+(?:\s*[,–-]\s*\d+)*\]")
_SENT = re.compile(r"(?<=[.!?])\s+(?=\S)")


def _key(s: str) -> str:
    s = _CITE.sub(" ", s).replace("**", "").replace("__", "")
    return " ".join(re.sub(r"[^\w\s]", " ", s.lower()).split())


_NUMBERED = re.compile(r"^(\s{0,6})(\d{1,3})([.)])(\s+.*)$")


def _renumber_after(lines: list[str], fence: list[bool], i: int, j: int) -> None:
    """A dropped numbered item: the items after it in the same list move up by one."""
    m = _NUMBERED.match(lines[i])
    if not m:
        return
    indent = len(m.group(1))
    for k in range(j, len(lines)):
        line = lines[k]
        if fence[k] or not line.strip():
            continue
        n = _NUMBERED.match(line)
        if n and len(n.group(1)) == indent:
            lines[k] = f"{n.group(1)}{max(1, int(n.group(2)) - 1)}{n.group(3)}{n.group(4)}"
        elif _HEAD_LEVEL.match(line) or (not line.startswith(" ") and not _ITEM.match(line)):
            break


def drop_overview_repeats(text: str) -> str:
    """§9.5: a bullet or paragraph of the body that is the overview's own sentence again (same words after the bold
    label and the [n] markers are removed) is dropped, then a heading left with nothing under it. Code is never
    touched; an answer with no plain overview paragraph first is returned as it is."""
    lines = text.split("\n")
    fence = [False] * len(lines)
    inside = False
    for i, line in enumerate(lines):
        if _FENCE_LINE.match(line):
            fence[i] = True
            inside = not inside
        else:
            fence[i] = inside
    i = 0
    while i < len(lines) and not lines[i].strip():
        i += 1
    if i == len(lines) or fence[i] or _ITEM.match(lines[i]) or _HEAD_LEVEL.match(lines[i]):
        return text
    start = i
    while i < len(lines) and lines[i].strip() and not (_ITEM.match(lines[i]) or _HEAD_LEVEL.match(lines[i])):
        i += 1
    overview = " ".join(x.strip() for x in lines[start:i])
    keys = {k for k in [_key(overview), *(_key(x) for x in _SENT.split(overview))] if len(k.split()) >= 3}
    if not keys:
        return text

    drop: set[int] = set()
    while i < len(lines):
        line = lines[i]
        if fence[i] or not line.strip() or _HEAD_LEVEL.match(line):
            i += 1
            continue
        m = _ITEM.match(line)
        if m:  # one list item and its indented continuation lines
            j = i + 1
            while j < len(lines) and lines[j].startswith("  ") and lines[j].strip() and not _ITEM.match(lines[j]):
                j += 1
            body = " ".join([m.group(1), *(x.strip() for x in lines[i + 1 : j])])
        else:  # one paragraph
            j = i
            while (
                j < len(lines)
                and lines[j].strip()
                and not fence[j]
                and not (_ITEM.match(lines[j]) or _HEAD_LEVEL.match(lines[j]))
            ):
                j += 1
            body = " ".join(x.strip() for x in lines[i:j])
        if _key(_BOLD_LABEL.sub("", body, count=1)) in keys:
            drop.update(range(i, j))
            if m:
                _renumber_after(lines, fence, i, j)
        i = j
    if not drop:
        return text
    kept = [(n, x) for n, x in enumerate(lines) if n not in drop]

    out: list[str] = []
    for k, (n, line) in enumerate(kept):  # a heading with nothing under it (until a heading of its level or higher)
        h = _HEAD_LEVEL.match(line)
        if h and not fence[n]:
            level = len(h.group(1))
            empty = True
            for n2, nxt in kept[k + 1 :]:
                if not nxt.strip():
                    continue
                h2 = _HEAD_LEVEL.match(nxt)
                empty = bool(h2 and not fence[n2] and len(h2.group(1)) <= level)
                break
            if empty:
                continue
        out.append(line)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()


def needs_restructure(text: str, r: Rules) -> bool:
    """A long answer with no list and no heading (code blocks do not count)."""
    cfg = r.harness.get("answerShape") or {}
    plain = _FENCE.sub("", text)
    if _LIST.search(plain) or _HEADING.search(plain):
        return False
    return len(_WORD.findall(plain)) > int(cfg.get("restructureMinWords") or 120)


def repair_messages(output: str, r: Rules) -> list[dict[str, str]]:
    msg = str((r.harness.get("answerShape") or {}).get("repairMessage") or "")
    return [{"role": "assistant", "content": output[:2500]}, {"role": "user", "content": msg}]
