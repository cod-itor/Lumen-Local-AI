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


def small_talk(original: str, english: str, r: Any) -> dict[str, Any]:
    """Greetings, thanks, "tell me a joke", "i'm bored", "how are you": one to three plain sentences, no headings or
    structured shape (owner 2026-12-02: "who are you" and "im bored" came back as essays with ## headings). The
    format answerFormat.smallTalk.format, enforced by code like a requested format; {} for anything else."""
    c = (r.harness.get("answerFormat") or {}).get("smallTalk") or {}
    if not c:
        return {}
    texts = [t.strip() for t in (original, english) if t and t.strip()]
    if any(p.search(t) for t in texts for p in r.patterns.get("router.GREETING", [])):
        return {**(c.get("format") or {}), "smallTalk": True}  # the greeting note already asks for a short reply
    own = r.patterns.get("answerFormat.smallTalk", [])
    if any(p.search(t) for t in texts for p in own):  # a joke, "i'm bored": the length is asked in the prompt
        return {**(c.get("format") or {}), "smallTalk": True, "smallTalkHint": True}
    return {}


def advice(original: str, english: str, r: Any) -> dict[str, Any]:
    """ "study at night or morning?", "which is better, X or Y": a balanced answer, no preference of Lumen's own ("I
    prefer studying at night"), no headings while short (live 2026-12-02). answerFormat.advice; {} otherwise."""
    c = (r.harness.get("answerFormat") or {}).get("advice") or {}
    texts = [t.strip() for t in (original, english) if t and t.strip()]
    if c and any(p.search(t) for t in texts for p in r.patterns.get("answerFormat.advice.patterns", [])):
        return {**(c.get("format") or {}), "advice": True}
    return {}


def drop_preference(text: str, r: Any) -> str:
    """Sentences that state a preference of the assistant's own are removed (never the whole answer, never code)."""
    pats = r.patterns.get("answerFormat.advice.preferencePatterns", [])
    if not pats:
        return text
    out: list[tuple[str, list[str]]] = []
    removed = False
    for kind, lines in _blocks(text):
        if kind in ("para", "list"):
            new_lines = []
            for line in lines:
                lead = (_ITEM.match(line) or re.match(r"^\s*", line)).group(0)  # type: ignore[union-attr]
                parts = sentences(line[len(lead) :])
                kept = [x for x in parts if not any(p.search(x) for p in pats)]
                if len(kept) < len(parts):
                    removed = True
                if kept:
                    new_lines.append(lead + " ".join(kept))
            if new_lines:
                out.append((kind, new_lines))
        else:
            out.append((kind, lines))
    if not removed:
        return text
    if not any(k in ("para", "list") for k, _ in out):
        return text
    return _join(out)


def hint_parts(fmt: dict[str, Any], r: Any) -> list[str]:
    """The format asked for as short phrases ("at most 3 sentences", "no headings"), for a repair message."""
    h = hint(fmt, r) if fmt else None
    if not h:
        return []
    m = re.search(r":\s*(.+?)\.?\)?\s*$", h)
    return [x.strip() for x in (m.group(1) if m else h).split(";") if x.strip()]


def hint(fmt: dict[str, Any], r: Any) -> str | None:
    """One line for the end of the user message, e.g. "(Required format: exactly one sentence.)". Small talk gets
    answerFormat.smallTalk.hint instead (code keeps only a generous ceiling, so the saved answer is the streamed one);
    a greeting none, its note already asks for a short reply."""
    cfg = r.harness.get("answerFormat") or {}
    if fmt.get("advice"):
        text = str((cfg.get("advice") or {}).get("hint") or "")
        return str(cfg.get("hintTemplate") or "(Required format: {parts}.)").replace("{parts}", text) if text else None
    if fmt.get("smallTalk"):
        text = str((cfg.get("smallTalk") or {}).get("hint") or "") if fmt.get("smallTalkHint") else ""
        return str(cfg.get("hintTemplate") or "(Required format: {parts}.)").replace("{parts}", text) if text else None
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
    if fmt.get("noHeadings") and texts.get("noHeadings"):
        parts.append(texts["noHeadings"])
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
    got = got[:n]
    while len(got) > 1 and got[-1].rstrip().endswith((":", "：")):  # a lead-in without its list says nothing
        got.pop()
    if got and got[-1].rstrip().endswith((":", "：")):
        return None
    return " ".join(got) if got else None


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
    if not kept:  # even the first sentence is too long: cut it at a clause end within the limit, never over it
        first = _first_sentences(_blocks(text), 1) or _prose(text)
        return _cut_sentence(first, limit)
    return _join(kept)


_CLAUSE_END = re.compile(r"[,;:–—]\s")
_CITES_IN = re.compile(r"\[\d+(?:\s*,\s*\d+)*\]")


def _cut_cfg() -> dict[str, Any]:
    from app.state import rules

    try:
        return (rules().harness.get("answerFormat") or {}).get("cut") or {}
    except RuntimeError:  # rules not loaded (a bare unit call): commas count only before a clause word
        return {}


def _finished(head: str, after: str, mark: str, cfg: dict[str, Any]) -> bool:
    """A cut after `head` reads as finished: a ; or dash always; a comma or colon only when what follows starts a
    new clause ("which", "and it", "because" …; answerFormat.cut.clauseStarters), and never after a dangling word."""
    last = re.sub(r"[^\w'-]", "", head.split()[-1]).casefold() if head.split() else ""
    if not last or last in {str(w).casefold() for w in cfg.get("danglingWords") or []}:
        return False
    if mark in ";–—":
        return True
    nxt = after.lstrip().split()
    first = re.sub(r"[^\w'-]", "", nxt[0]).casefold() if nxt else ""
    return first in {str(w).casefold() for w in cfg.get("clauseStarters") or []}


def _trim_dangling(words: list[str], cfg: dict[str, Any]) -> list[str]:
    """Words cut after the limit: a clause just begun ("… applications that you") goes back to before its first
    word when that keeps at least half; then dangling words ("for", "the" …) come off the end."""
    starts = {str(w).casefold() for w in cfg.get("cutBeforeWords") or []}
    tail = int(cfg.get("cutBeforeWithin", 4))
    for i in range(len(words) - 1, max(0, len(words) - 1 - tail), -1):
        if re.sub(r"[^\w'-]", "", words[i]).casefold() in starts and i * 2 >= len(words):
            words = words[:i]
            break
    dangling = {str(w).casefold() for w in cfg.get("danglingWords") or []}
    while len(words) > 1 and re.sub(r"[^\w'-]", "", words[-1]).casefold() in dangling:
        words = words[:-1]
    return words


def _cut_sentence(sentence: str, limit: int) -> str:
    """One sentence over the word limit (owner QA 2026-12-02: "make it 20 words" returned 29): cut at the last clause
    end that fits and reads as finished (live 2026-12-02: a cut at the comma of "stand-alone, production-grade" left
    "… for creating stand-alone [1]."), else after `limit` words with dangling words ("for", "the", "and" …) taken
    off; it ends with a full stop and keeps the sentence's citations. At most `limit` words, citations counted."""
    if count_words(sentence) <= limit:
        return sentence
    cfg = _cut_cfg()
    cites = list(dict.fromkeys(_CITES_IN.findall(sentence)))
    body = _CITES_IN.sub("", sentence)
    room = max(1, limit - len(cites))
    best = ""
    for m in _CLAUSE_END.finditer(body):
        head = body[: m.start()]
        n = count_words(head)
        if n > room:
            break
        if n * 2 >= room and _finished(head, body[m.end() :], m.group(0)[0], cfg):
            best = head
    if not best:
        fit: list[str] = []
        for w in body.split():  # counted as the grader counts ("open-source" is two words)
            if count_words(" ".join([*fit, w])) > room:
                break
            fit.append(w)
        best = " ".join(_trim_dangling(fit or body.split()[:1], cfg))
    best = best.rstrip(" ,;:–—-").rstrip(".!?")
    tail = (" " + " ".join(cites)) if cites else ""
    return f"{best}{tail}."


def cuts_mid_sentence(text: str, fmt: dict[str, Any] | None) -> bool:
    """True when the stated word limit can only be kept by cutting the first sentence (no whole sentence fits)."""
    limit = (fmt or {}).get("maxWords")
    if not (_is_count(limit) and limit > 0) or (fmt or {}).get("smallTalk") or count_words(text) <= limit:
        return False
    first = _first_sentences(_blocks(text), 1) or _prose(text)
    return count_words(first) > limit


def limit_words(text: str, fmt: dict[str, Any] | None) -> str:
    """The stated word limit applied again after code added citations (auto-cite, carried [n]): never over it."""
    limit = (fmt or {}).get("maxWords")
    return _limit_words(text, limit) if _is_count(limit) and limit > 0 and count_words(text) > limit else text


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
    below = fmt.get("noHeadingsBelowWords")
    if _is_count(below) and count_words(text) < below:  # a short advice answer: no headings
        fmt = {**fmt, "noHeadings": True}
    if fmt.get("noHeadings"):  # "no headings" (or a list asked for in Settings): heading lines go, text stays
        if any(b[0] == "heading" for b in blocks):
            blocks = [b for b in blocks if b[0] != "heading"]
            text = _join(blocks)
    if fmt.get("mergeLists"):  # the person's list is the whole shape: one list, the lead paragraph before it
        lists = [i for i, (kind, _) in enumerate(blocks) if kind == "list"]
        if len(lists) > 1 or (lists and any(k == "para" for k, _ in blocks[lists[0] + 1 :])):
            first = lists[0]
            merged = [ln for i in lists for ln in blocks[i][1] if ln.strip()]
            lead = [b for b in blocks[:first] if b[0] == "para" and len(sentences(" ".join(b[1]))) == 1][:1]
            blocks = lead + [("list", merged)]
        text = _join(blocks)
    at = _single_list(blocks)
    if at is not None:
        lines = blocks[at][1]
        want_bullets, want_numbers = "bullets" in fmt, "numbered" in fmt
        is_ordered = bool(_ORDERED.match(lines[0]))
        n = fmt.get("items")
        if not _is_count(n):
            n = fmt.get("maxItems")  # small talk: a list of suggestions keeps its lead-in and its first items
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


def unmet_count(text: str, fmt: dict[str, Any] | None, r: Any) -> list[str]:
    """A stated word or sentence count the model's own answer (before code cut it) is over: one repair, so the answer
    is written to fit instead of cut (owner QA 2026-12-02). Small talk is only cut by code."""
    if not fmt or fmt.get("smallTalk") or fmt.get("fromPreferences"):
        return []
    texts: dict[str, str] = (r.harness.get("answerFormat") or {}).get("hints") or {}
    missing: list[str] = []
    limit = fmt.get("maxWords")
    if _is_count(limit) and limit > 0 and count_words(text) > limit:
        missing.append((texts.get("maxWords") or "fewer than {n} words in total").replace("{n}", str(limit)))
    n_sent = 1 if fmt.get("oneSentence") else fmt.get("sentences")
    if _is_count(n_sent) and n_sent:
        got = [
            s for kind, lines in _blocks(text) if kind in ("para", "list") for s in sentences(_prose("\n".join(lines)))
        ]
        if len(got) > n_sent:
            key = "oneSentence" if fmt.get("oneSentence") else "sentences"
            missing.append((texts.get(key) or "at most {n} sentences").replace("{n}", str(n_sent)))
    return missing


def unmet_shape(text: str, fmt: dict[str, Any] | None, r: Any) -> list[str]:
    """For a format from the person's Settings ("Answer in three short bullet points."): what the model's own shape
    breaks before code fixes it — headings, more than one list, the wrong number of items, far too long. Code makes it
    fit afterwards, but cutting can drop most of the answer, so finalize asks the model once (§9.4)."""
    if not fmt or not fmt.get("fromPreferences"):
        return []
    blocks = _blocks(text)
    texts: dict[str, str] = (r.harness.get("answerFormat") or {}).get("hints") or {}
    broken: list[str] = []
    if fmt.get("noHeadings") and any(k == "heading" for k, _ in blocks):
        broken.append(texts.get("noHeadings") or "no headings")
    lists = [lines for kind, lines in blocks if kind == "list"]
    n = fmt.get("items")
    if fmt.get("mergeLists") and (len(lists) > 1 or (_is_count(n) and lists and len(_items(lists[0])) != n)):
        key = "bullets" if _is_count(fmt.get("bullets")) else "items"
        broken.append((texts.get(key) or "a list of exactly {n} items").replace("{n}", str(n or "")))
    limit = fmt.get("maxWords")
    if _is_count(limit) and limit and count_words(text) > 2 * limit:
        broken.append((texts.get("maxWords") or "fewer than {n} words in total").replace("{n}", str(limit)))
    return list(dict.fromkeys(broken))


def repair_messages(output: str, missing: list[str]) -> list[dict[str, str]]:
    msg = f"Your answer must be written as {' and '.join(missing)}. Rewrite the whole answer in that format."
    return [{"role": "assistant", "content": output[:2000]}, {"role": "user", "content": msg}]
