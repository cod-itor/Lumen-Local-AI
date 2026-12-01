"""Document parsing and cleaning (AI_SERVICE.md §13 steps 1–2). Pages are 1-based; non-PDF files are one page."""

from __future__ import annotations

import re
from collections import Counter
from pathlib import Path

from app.errors import ServiceError
from app.harness.normalize import normalize

MAX_PAGES = 300
_LIST_LINE = re.compile(r"^\s*(?:[-*+•]|\d+[.)]|#{1,6}\s)")
FRAGMENT_MIN_LINES = 20  # some PDF writers (e.g. Google Docs) place every word separately → one word per line
FRAGMENT_SHARE = 0.6


def _fragmented(text: str) -> bool:
    lines = [ln for ln in text.splitlines() if ln.strip()]
    return len(lines) >= FRAGMENT_MIN_LINES and sum(len(ln.split()) == 1 for ln in lines) >= FRAGMENT_SHARE * len(lines)


def _pdf_page_text(page: object) -> str:
    """pypdf's plain extraction; when it comes out one word per line, the layout mode (which rebuilds lines from the
    word positions) with its column padding collapsed."""
    text = page.extract_text() or ""  # type: ignore[attr-defined]
    if not _fragmented(text):
        return text
    layout = page.extract_text(extraction_mode="layout") or ""  # type: ignore[attr-defined]
    lines = [re.sub(r"[ \t]{2,}", " ", ln).strip() for ln in layout.splitlines()]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip() or text


def parse(path: Path, mime: str) -> tuple[list[str], bool]:
    """Raw page texts and whether the file is paginated (PDF)."""
    try:
        if mime == "application/pdf" or path.suffix.lower() == ".pdf":
            from pypdf import PdfReader

            reader = PdfReader(str(path))
            if len(reader.pages) > MAX_PAGES:
                raise ServiceError("TOO_MANY_PAGES", f"This PDF has more than {MAX_PAGES} pages.", 422)
            pages = [_pdf_page_text(p) for p in reader.pages]
            if not pages:
                raise ServiceError("EMPTY_DOCUMENT", "This document has no text.", 422)
            if sum(1 for p in pages if len(p.strip()) < 30) >= 0.5 * len(pages):
                raise ServiceError("SCANNED_PDF", "This PDF has no selectable text; OCR is not supported.", 422)
            return pages, True
        if path.suffix.lower() == ".docx":
            import docx

            d = docx.Document(str(path))
            parts: list[str] = []
            for block in d.iter_inner_content():
                if hasattr(block, "rows"):
                    for row in block.rows:
                        parts.append(" | ".join(c.text.strip() for c in row.cells))
                    parts.append("")
                else:
                    parts.append(block.text)
                    parts.append("")
            return ["\n".join(parts)], False
        return [path.read_text("utf-8")], False
    except ServiceError:
        raise
    except Exception as e:  # noqa: BLE001
        raise ServiceError("PARSE_FAILED", "Could not read this file.", 422) from e


def _key(line: str) -> str:
    return re.sub(r"\d+", "#", line.strip().lower())


_EDGE = 3  # a header or footer sits in the first or last few lines of a page


def _edge_lines(page: str) -> set[int]:
    """Indexes of the first and last `_EDGE` non-empty lines: only these can be a running header or footer. (Looking
    at every line deleted table cells and labels that repeat in the body of each page.)"""
    idx = [i for i, line in enumerate(page.split("\n")) if line.strip()]
    return set(idx[:_EDGE]) | set(idx[-_EDGE:])


def is_text_file(path: Path, mime: str) -> bool:
    """Markdown and plain text: their line breaks carry structure (tables, lists, headings, code)."""
    if mime == "application/pdf" or path.suffix.lower() in (".pdf", ".docx"):
        return False
    return True


_FENCE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")
_HEADING = re.compile(r"^\s{0,3}#{1,6}(\s|$)")
_ITEM = re.compile(r"^\s*(?:[-*+•]|\d{1,3}[.)])\s+\S")
_QUOTE = re.compile(r"^\s{0,3}>")
_RULE = re.compile(r"^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$")


def is_table_row(line: str) -> bool:
    t = line.strip()
    return t.startswith("|") or t.count("|") >= 2


def _keep_lines(page: str) -> str:
    """A Markdown or text page with its structure: code blocks verbatim; headings, table rows, list items (with their
    indentation), quotes and rules each on their own line; only wrapped prose lines (and an item's continuation) are
    joined. A line ending with two spaces or a backslash is a hard break and stays a line."""
    out: list[str] = []
    fence: str | None = None
    joinable = False  # the last output line is prose or a list item that a wrapped line continues
    for raw in page.split("\n"):
        line = raw.rstrip()
        m = _FENCE.match(line)
        if fence is not None:
            out.append(raw.rstrip("\n"))
            if m and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence):
                fence = None
            continue
        if m:
            fence = m.group(1)
            out.append(line)
            joinable = False
            continue
        if not line.strip():
            out.append("")
            joinable = False
            continue
        hard = raw.endswith(("  ", "\\"))
        if _HEADING.match(line) or is_table_row(line) or _QUOTE.match(line) or _RULE.match(line):
            out.append(line)
            joinable = False
        elif _ITEM.match(line):
            out.append(line)
            joinable = not hard
        elif joinable:
            out[-1] += " " + line.strip()
            joinable = not hard
        else:
            out.append(line.strip())
            joinable = not hard
    return "\n".join(out)


def clean(pages: list[str], guardrails: dict | None = None, *, keep_lines: bool = False) -> list[str]:
    """Remove repeated headers/footers (≥ 4 pages), join hyphenated breaks and wrapped lines, normalize.
    `keep_lines` (Markdown and text files): the line structure stays, see _keep_lines."""
    pages = [p.replace("\r\n", "\n").replace("\r", "\n") for p in pages]
    if keep_lines:
        return [normalize(_keep_lines(p), guardrails).strip() for p in pages]
    repeated: set[str] = set()
    if len(pages) >= 4:
        counts = Counter(k for p in pages for k in {_key(p.split("\n")[i]) for i in _edge_lines(p)})
        repeated = {k for k, c in counts.items() if c >= 0.5 * len(pages)}
    out = []
    for p in pages:
        all_lines = p.split("\n")
        edge = _edge_lines(p) if repeated else set()
        lines = [line for i, line in enumerate(all_lines) if not (i in edge and _key(line) in repeated)]
        text = re.sub(r"(\w)-\n(\w)", r"\1\2", "\n".join(lines))
        paras = re.split(r"\n\s*\n", text)
        joined = []
        for para in paras:
            buf = ""
            for line in para.split("\n"):
                if not line.strip():
                    continue
                if not buf:
                    buf = line.strip()
                elif _LIST_LINE.match(line):
                    buf += "\n" + line.strip()
                else:
                    buf += " " + line.strip()
            if buf:
                joined.append(buf)
        out.append(normalize("\n\n".join(joined), guardrails).strip())
    return out
