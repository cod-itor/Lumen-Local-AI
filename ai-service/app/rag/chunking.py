"""Sentence-packed chunks with overlap, never crossing pages (AI_SERVICE.md §13 step 4)."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from app.harness.budget import est_tokens

_EN_SPLIT = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9\"“(])")


@dataclass
class Chunk:
    page: int | None
    ordinal: int
    start: int
    end: int
    text: str


def _tok(text: str, harness: dict[str, Any]) -> int:
    return est_tokens(text, harness, 1.0, messages=0)


def _sentences(text: str, khmer_ends: list[str]) -> list[tuple[int, int]]:
    """Sentence spans of a page: paragraphs (blank lines), then EN and KM sentence ends."""
    ends = "".join(re.escape(e) for e in khmer_ends)
    km_split = re.compile(rf"(?<=[{ends}])\s*")
    spans: list[tuple[int, int]] = []
    for para in re.finditer(r"[^\n](?:.|\n(?!\s*\n))*", text):
        p_start, p_text = para.start(), para.group(0)
        cuts = {0, len(p_text)}
        for m in _EN_SPLIT.finditer(p_text):
            cuts.add(m.end())
        for m in km_split.finditer(p_text):
            if 0 < m.end() < len(p_text):
                cuts.add(m.end())
        pts = sorted(cuts)
        for a, b in zip(pts, pts[1:], strict=False):
            seg = p_text[a:b]
            if seg.strip():
                lead = len(seg) - len(seg.lstrip())
                spans.append((p_start + a + lead, p_start + a + len(seg.rstrip())))
    return spans


_FENCE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")
_HEADING = re.compile(r"^\s{0,3}#{1,6}(\s|$)")
_ITEM = re.compile(r"^\s*(?:[-*+•]|\d{1,3}[.)])\s+\S")


def _is_row(line: str) -> bool:
    t = line.strip()
    return t.startswith("|") or t.count("|") >= 2


def _trim(text: str, a: int, b: int) -> tuple[int, int] | None:
    seg = text[a:b]
    if not seg.strip():
        return None
    return a + len(seg) - len(seg.lstrip()), a + len(seg.rstrip())


def _blocks(text: str, khmer_ends: list[str]) -> list[tuple[int, int, str]]:
    """Units of a Markdown or text page that keeps its lines: (start, end, kind). A code block, a table row, a list
    item (with its continuation lines) and a heading are each one unit; prose paragraphs are cut into sentences."""
    units: list[tuple[int, int, str]] = []
    para: tuple[int, int] | None = None  # a prose paragraph being collected
    item: tuple[int, int] | None = None
    fence: tuple[str, int] | None = None  # (marker, start offset)

    def flush() -> None:
        nonlocal para, item
        if para:
            a, b = para
            units.extend((a + x, a + y, "text") for x, y in _sentences(text[a:b], khmer_ends))
        if item and (span := _trim(text, *item)):
            units.append((*span, "item"))
        para = item = None

    pos = 0
    for line in text.split("\n"):
        a, b = pos, pos + len(line)
        pos = b + 1
        m = _FENCE.match(line)
        if fence is not None:
            if m and m.group(1)[0] == fence[0][0] and len(m.group(1)) >= len(fence[0]):
                if span := _trim(text, fence[1], b):
                    units.append((*span, "code"))
                fence = None
            continue
        if m:
            flush()
            fence = (m.group(1), a)
            continue
        if not line.strip():
            flush()
            continue
        if _HEADING.match(line) or _is_row(line):
            flush()
            if span := _trim(text, a, b):
                units.append((*span, "heading" if _HEADING.match(line) else "row"))
        elif _ITEM.match(line):
            flush()
            item = (a, b)
        elif item is not None:
            item = (item[0], b)  # the item's continuation
        else:
            para = (para[0], b) if para else (a, b)
    if fence is not None and (span := _trim(text, fence[1], len(text))):
        units.append((*span, "code"))  # a code block that is never closed runs to the end
    flush()
    return units


def _greedy(s: str, bounds: list[int], target: int, harness: dict[str, Any]) -> list[tuple[int, int]]:
    """Pack `s` into pieces of at most `target` tokens, cutting only at `bounds` (offsets into `s`)."""
    out: list[tuple[int, int]] = []
    start = last = 0
    for cut in [*bounds, len(s)]:
        if cut <= last:
            continue
        if last > start and _tok(s[start:cut], harness) > target:
            out.append((start, last))
            start = last
        last = cut
    if start < len(s):
        out.append((start, len(s)))
    return out


def _khmer_bounds(s: str) -> list[int]:
    try:
        import khmercut

        pos, bounds = 0, []
        for t in khmercut.tokenize(s):
            pos += len(t)
            bounds.append(pos)
        return bounds
    except Exception:  # noqa: BLE001 — the segmenter is best effort
        return []


def _split_long(text: str, span: tuple[int, int], target: int, harness: dict[str, Any]) -> list[tuple[int, int]]:
    """A sentence longer than the target is cut at word boundaries; a piece that is still too long (Khmer with few
    spaces, Chinese, one endless token) is cut between Khmer words and finally by length, so no chunk exceeds the
    target and the embedding model never silently truncates it."""
    a, b = span
    s = text[a:b]
    if _tok(s, harness) <= target:
        return [span]
    pieces = _greedy(s, [m.end() for m in re.finditer(r"\s+", s)], target, harness)
    out: list[tuple[int, int]] = []
    for x, y in pieces:
        if _tok(s[x:y], harness) <= target:
            out.append((x, y))
            continue
        for x2, y2 in _greedy(s[x:y], _khmer_bounds(s[x:y]), target, harness):
            part = s[x + x2 : x + y2]
            tokens = _tok(part, harness)
            if tokens <= target:
                out.append((x + x2, x + y2))
                continue
            step = max(1, int(len(part) * (target - 2) / tokens))  # hard cut by length
            out += [(x + x2 + i, min(x + y2, x + x2 + i + step)) for i in range(0, len(part), step)]
    return [(a + x, a + y) for x, y in out if s[x:y].strip()]


def _split_lines(text: str, span: tuple[int, int], target: int, harness: dict[str, Any]) -> list[tuple[int, int]]:
    """A code block longer than the target is cut between its lines (a line still too long, by _split_long)."""
    a, b = span
    s = text[a:b]
    out: list[tuple[int, int]] = []
    for x, y in _greedy(s, [m.end() for m in re.finditer(r"\n", s)], target, harness):
        if piece := _trim(text, a + x, a + y):
            out += _split_long(text, piece, target, harness)
    return out


def chunk_pages(pages: list[str], paginated: bool, harness: dict[str, Any], *, structured: bool = False) -> list[Chunk]:
    """`structured` (Markdown and text files, cleaned with keep_lines): chunks are cut between code blocks, table
    rows, list items and headings, never inside a table row, and a new chunk starts at a heading when the current
    one is big enough. PDF and DOCX pages are packed by sentences."""
    cfg = harness["chunking"]
    target, overlap, minimum = cfg["targetTokens"], cfg["overlapTokens"], cfg["minChunkTokens"]
    khmer_ends = cfg.get("khmerSentenceEnds", ["។", "៕", "?", "!"])
    chunks: list[Chunk] = []
    for n, text in enumerate(pages, start=1):
        page = n if paginated else None
        units: list[tuple[int, int]] = []
        headings: set[int] = set()  # unit indexes that start a section
        spans = _blocks(text, khmer_ends) if structured else [(a, b, "text") for a, b in _sentences(text, khmer_ends)]
        for a, b, kind in spans:
            if kind == "heading":
                headings.add(len(units))
            units += (_split_lines if kind == "code" else _split_long)(text, (a, b), target, harness)
        if not units:
            continue
        toks = [_tok(text[a:b], harness) for a, b in units]
        page_chunks: list[tuple[int, int]] = []
        i = 0
        while i < len(units):
            j, total = i, 0
            while j < len(units) and (j == i or total + toks[j] <= target):
                if j > i and j in headings and total >= minimum:
                    break  # a section starts here
                total += toks[j]
                j += 1
            page_chunks.append((i, j))
            if j >= len(units):
                break
            k, back = j, 0
            while k - 1 > i and back + toks[k - 1] <= overlap:
                k -= 1
                back += toks[k]
            i = max(k, i + 1)
            # The overlap only helps when the next unit fits behind it; otherwise the "new" chunk would end at the
            # same place as this one (a pure suffix), so start cleanly at the next unit.
            if sum(toks[i:j]) + toks[j] > target or j in headings:
                i = j  # (a section starts cleanly at its heading, without the end of the one before)
        if len(page_chunks) > 1:
            last_i, last_j = page_chunks[-1]
            if sum(toks[last_i:last_j]) < minimum:
                prev_i, _ = page_chunks[-2]
                page_chunks[-2:] = [(prev_i, last_j)]
        for i, j in page_chunks:
            a, b = units[i][0], units[j - 1][1]
            chunks.append(Chunk(page=page, ordinal=len(chunks), start=a, end=b, text=text[a:b]))
    return chunks
