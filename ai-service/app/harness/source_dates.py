"""F3c (WEB and RAG answers): a "reported on <date>" the sources do not have is removed (rules/harness.yaml →
style.reportedDateIntro).

A small model joins the dates it sees in the prompt (today's date, each source header's date) into a new one:
"Maximum area 16,000 km2 (reported on 2 October 2026) [1]" when source 1 is undated and says nothing about October.
A date after a reporting phrase stays only when a source's text has that date, or a source is dated that day (that
month, for "October 2026"); otherwise the phrase is removed and an emptied bracket with it. Code is never changed.
"""

from __future__ import annotations

import re
from functools import lru_cache
from typing import Any

from app.harness.style import _outside_code

_MONTHS = {
    m: i + 1
    for i, names in enumerate(
        [
            ("january", "jan"),
            ("february", "feb"),
            ("march", "mar"),
            ("april", "apr"),
            ("may",),
            ("june", "jun"),
            ("july", "jul"),
            ("august", "aug"),
            ("september", "sep", "sept"),
            ("october", "oct"),
            ("november", "nov"),
            ("december", "dec"),
        ]
    )
    for m in names
}
_MONTH = "(?:" + "|".join(sorted(_MONTHS, key=len, reverse=True)) + r")\.?"
_DATE = (
    rf"(?:(?P<d1>\d{{1,2}})(?:st|nd|rd|th)?\s{{1,2}}(?:of\s{{1,2}})?(?P<m1>{_MONTH}),?\s{{1,2}}(?P<y1>\d{{4}})"
    rf"|(?P<m2>{_MONTH})\s{{1,2}}(?P<d2>\d{{1,2}})(?:st|nd|rd|th)?,?\s{{1,2}}(?P<y2>\d{{4}})"
    r"|(?P<y3>\d{4})-(?P<m3>\d{1,2})-(?P<d3>\d{1,2})"
    rf"|(?P<m4>{_MONTH})\s{{1,2}}(?P<y4>\d{{4}}))\b"
)
_ANY_DATE = re.compile(_DATE, re.IGNORECASE)
_EMPTY_BRACKET = re.compile(r"\s*\(\s*[,;:]?\s*\)")
_SPACE_BEFORE = re.compile(r"(?<=\S) +(?=[.,;:!?)\]])|(?<=\() +")
_SPACES = re.compile(r"(?<=\S) {2,}(?=\S)")
_LEFT_COMMA = re.compile(r"(^\s*(?:[-*+•>]\s+|\d{1,3}[.)]\s+)?|[.!?:]\s+)[,;]\s*([*_]*)(\w)")


def _parts(m: re.Match[str]) -> tuple[int, int, int | None] | None:
    """(year, month, day or None for "October 2026")."""
    for k in "1234":
        y = m.group(f"y{k}")
        if y:
            mon = m.group(f"m{k}")
            month = int(mon) if mon.isdigit() else _MONTHS.get(mon.rstrip(".").casefold(), 0)
            day = m.groupdict().get(f"d{k}")
            if not 1 <= month <= 12:
                return None
            return int(y), month, int(day) if day else None
    return None


def known_dates(sources: list[dict[str, Any]]) -> set[tuple[int, int, int | None]]:
    """Every date in the sources' text, and each source's own date, as (y, m, d) and (y, m, None)."""
    out: set[tuple[int, int, int | None]] = set()
    for src in sources:
        for value in (src.get("text") or src.get("snippet") or "", src.get("publishedAt") or ""):
            for m in _ANY_DATE.finditer(str(value)):
                p = _parts(m)
                if p:
                    out |= {p, (p[0], p[1], None)}
    return out


@lru_cache(maxsize=4)
def _reported(intro: str) -> re.Pattern[str]:
    return re.compile(f"(?:{intro}){_DATE}", re.IGNORECASE)


def drop_unsourced(text: str, intro: re.Pattern[str] | None, sources: list[dict[str, Any]]) -> str:
    """The answer without the reporting phrases whose date no source has; unchanged when every date is found."""
    if intro is None or not sources:
        return text
    rx = _reported(intro.pattern)
    known = known_dates(sources)

    def fix(part: str) -> str:
        def drop(m: re.Match[str]) -> str:
            p = _parts(m)
            if p is None or p in known:
                return m.group(0)
            if m.group(0).startswith(","):
                return "\x00"  # ", as of …," in the middle: both commas go (below)
            return re.match(r"\s*", m.group(0)).group(0)  # type: ignore[union-attr]  # "- As of …" keeps "- "

        out = rx.sub(drop, part)
        if out == part:
            return part
        out = re.sub(r"\x00\s*,", "", out).replace("\x00", "")
        out = _EMPTY_BRACKET.sub("", out)
        # "As of 2 October 2026, the area …" → "The area …"
        out = _LEFT_COMMA.sub(lambda x: x.group(1) + x.group(2) + x.group(3).upper(), out)
        return _SPACES.sub(" ", _SPACE_BEFORE.sub("", out))

    from app.harness.source_labels import _code_lines

    lines = text.split("\n")
    code = _code_lines(lines)  # fenced code is never changed
    return "\n".join(line if code[i] else _outside_code(line, fix) for i, line in enumerate(lines))
