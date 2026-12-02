"""Source trust and freshness (rules/harness.yaml → web.trust, web.freshness; HARNESS.md §7.4).

A site's level comes from its domain: BLOCK (never read), HIGH, GOOD, NEUTRAL or LOW. Freshness comes from the page's
date. Both only move pages and chunks up or down; the model never sees them.
"""

from __future__ import annotations

import re
from datetime import UTC, date, datetime
from typing import Any
from urllib.parse import urlsplit

from app.rules.models import Rules

LEVELS = ("HIGH", "GOOD", "NEUTRAL", "LOW")
_DATE = re.compile(r"(\d{4})-(\d{1,2})-(\d{1,2})")


def _host(url: str) -> str:
    return (urlsplit(url).hostname or "").lower().rstrip(".").removeprefix("www.")


def _under(host: str, domain: str) -> bool:
    d = domain.lower().strip(".")
    return host == d or host.endswith("." + d)


def level(url: str, r: Rules) -> str:
    """BLOCK, HIGH, GOOD, NEUTRAL or LOW for the site of `url`."""
    cfg = (r.harness.get("web") or {}).get("trust") or {}
    host = _host(url)
    if not host:
        return "NEUTRAL"
    if any(_under(host, d) for d in (cfg.get("block") or {}).get("domains") or []):
        return "BLOCK"
    high = cfg.get("high") or {}
    if any(host.endswith(str(s).lower()) for s in high.get("suffixes") or []) or any(
        _under(host, d) for d in high.get("domains") or []
    ):
        return "HIGH"
    if any(_under(host, d) for d in (cfg.get("good") or {}).get("domains") or []):
        return "GOOD"
    labels = host.split(".")[:-1]  # the top-level domain is not a word
    parts = {p for label in labels for p in [label, *label.split("-")]}

    def has_word(words: list[str]) -> bool:
        ws = {str(w).lower() for w in words}
        return any(p in ws or (p.endswith("s") and p[:-1] in ws) for p in parts)

    if has_word((cfg.get("block") or {}).get("words") or []):
        return "BLOCK"
    low = cfg.get("low") or {}
    if any(_under(host, d) for d in low.get("domains") or []) or has_word(low.get("words") or []):
        return "LOW"
    return "NEUTRAL"


def drop_low(items: list[Any], url_of: Any, r: Rules) -> list[Any]:
    """LOW sites (video, social, trip listings) leave while `trust.dropLowWhenOthers` other items are there."""
    need = int(((r.harness.get("web") or {}).get("trust") or {}).get("dropLowWhenOthers") or 0)
    if need <= 0:
        return items
    others = [x for x in items if level(url_of(x), r) not in ("LOW", "BLOCK")]
    return others if len(others) >= need and len(others) < len(items) else items


def weight(lvl: str, r: Rules) -> float:
    w = ((r.harness.get("web") or {}).get("trust") or {}).get("weights") or {}
    return float(w.get(lvl, 0.0))


def parse_date(text: str | None) -> date | None:
    """The date of "2024-05-01", "2024-05-01T08:00:00+00:00" and the like; None when there is none."""
    m = _DATE.search(str(text or ""))
    if not m:
        return None
    try:
        return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None


def freshness(published: str | None, today: date | None, r: Rules) -> float:
    """1 within freshDays, falling linearly to 0 at staleDays; `undated` when the page has no date."""
    cfg = (r.harness.get("web") or {}).get("freshness") or {}
    d = parse_date(published)
    if d is None:
        return float(cfg.get("undated", -0.1))
    days = max(0, ((today or datetime.now(UTC).date()) - d).days)  # a date in the future counts as today
    fresh, stale = int(cfg.get("freshDays") or 30), int(cfg.get("staleDays") or 365)
    if days <= fresh:
        return 1.0
    if days >= stale:
        return 0.0
    return round(1.0 - (days - fresh) / (stale - fresh), 4)


def order_results(
    results: list[dict[str, Any]], r: Rules, *, current: bool = False, today: date | None = None
) -> list[dict[str, Any]]:
    """Stage 1, before fetching: block-list pages dropped, the rest ordered by
    1 - (rank-1)/maxResults + trust weight (+ freshness for a current-info question). Stable for equal scores."""
    n = max(1, int(r.harness["web"].get("maxResults") or 10))
    scored: list[tuple[float, int, dict[str, Any]]] = []
    for i, res in enumerate(results):
        lvl = level(str(res.get("url") or ""), r) if not res.get("snippetOnly") else "NEUTRAL"
        if lvl == "BLOCK":
            continue
        pre = 1.0 - i / n + weight(lvl, r)
        if current:
            pre += freshness(res.get("publishedDate"), today, r)
        scored.append((pre, i, res))
    scored.sort(key=lambda x: (-x[0], x[1]))
    return [res for _, _, res in scored]


def rerank_score(sim: float, lvl: str, fresh: float, r: Rules) -> float:
    """Stage 2, after embedding: similarity + trust and freshness nudges, only above the similarity floor."""
    cfg = (r.harness.get("web") or {}).get("trust") or {}
    if sim < float(cfg.get("minSimilarity") or 0.0):
        return sim
    k = cfg.get("rerank") or {}
    return sim + float(k.get("trust") or 0.0) * weight(lvl, r) + float(k.get("fresh") or 0.0) * fresh


def stale_year(chunks: list[Any], today: date | None, r: Rules) -> int | None:
    """For a current-info question: the newest year among the sources when every source is at least staleDays old
    or undated (and at least one is dated); else None."""
    dates = [parse_date(getattr(c, "published_at", None)) for c in chunks]
    if not chunks or any(freshness(getattr(c, "published_at", None), today, r) > 0 for c in chunks):
        return None
    years = [d.year for d in dates if d]
    return max(years) if years else None


def newest_not_fresh(chunks: list[Any], today: date | None, r: Rules) -> date | None:
    """Item 6: for a current-info question, the newest source date when no source is within freshDays (and at least
    one is dated); None otherwise."""
    if not chunks or any(freshness(getattr(c, "published_at", None), today, r) >= 1.0 for c in chunks):
        return None
    dates = [d for c in chunks if (d := parse_date(getattr(c, "published_at", None)))]
    return max(dates) if dates else None


def _say_date(d: date, lang: str, r: Rules) -> str:
    """ "2 December 2026"; Khmer: Khmer digits and month names (web.freshness.monthNames)."""
    names = (((r.harness.get("web") or {}).get("freshness") or {}).get("monthNames") or {}).get(lang) or []
    month = str(names[d.month - 1]) if len(names) == 12 else d.strftime("%B")
    out = f"{d.day} {month} {d.year}"
    return out.translate(str.maketrans("0123456789", "០១២៣៤៥៦៧៨៩")) if lang == "KM" else out


def drop_stale(results: list[dict[str, Any]], today: date | None, r: Rules) -> list[dict[str, Any]]:
    """A current-info question: results dated staleDays or more ago are dropped while a newer dated result is there
    (undated results stay; when every dated result is old, all stay and the stale note tells the reader)."""
    dated = [res for res in results if parse_date(res.get("publishedDate"))]
    old = [res for res in dated if freshness(res.get("publishedDate"), today, r) <= 0]
    if not old or len(old) == len(dated):
        return results
    ids = {id(x) for x in old}
    return [res for res in results if id(res) not in ids]


def stale_note(year: int, r: Rules) -> str:
    cfg = (r.harness.get("web") or {}).get("freshness") or {}
    return str(cfg.get("staleNote") or "The newest source is from {year}; say the year of any figure.").format(
        year=year
    )


_SENTENCE_END = re.compile(r"[.!?។]\s|\n")


def stale_lead(answer: str, year: int, r: Rules) -> dict[str, str] | None:
    """web.freshness.staleLead (EN + KM) when the answer's first sentence does not name the newest source's year:
    a current-info answer from old sources must say so first, never read as the latest news."""
    texts = ((r.harness.get("web") or {}).get("freshness") or {}).get("staleLead") or {}
    if not texts.get("EN"):
        return None
    body = answer.strip()
    m = _SENTENCE_END.search(body)
    first = body[: m.start() + 1] if m else body
    if str(year) in first:
        return None
    return {k: str(v).format(year=year) for k, v in texts.items() if v}


# ---------------------------------------------------------------- lines for the reader, under a web answer

_CITES = re.compile(r"\[\d+(?:\s*,\s*\d+)*\]")
_A_YEAR = re.compile(r"(?<!\d)(1[5-9]\d{2}|20\d{2})(?!\d)")
_A_NUMBER = re.compile(r"\d")


def _line(texts: dict[str, Any], **values: Any) -> str:
    en, km = str(texts.get("EN") or ""), str(texts.get("KM") or texts.get("EN") or "")
    return f"_{en.format(**values)}_\n\n_{km.format(**values)}_"


def reader_lines(answer: str, context: dict[str, Any], r: Rules) -> list[str]:
    """The figures-year line (current-info question, old sources, a number without a year) and the low-trust caution
    (every cited source NEUTRAL or LOW; all sources when none is cited). EN + KM, each at most once."""
    w = r.harness.get("web") or {}
    plain = _CITES.sub(" ", answer)
    out: list[str] = []
    year = context.get("staleYear")
    fig = (w.get("freshness") or {}).get("figuresLine")
    if year and fig and _A_NUMBER.search(plain) and not _A_YEAR.search(plain):
        out.append(_line(fig, year=year))
    newest, searched = context.get("newestSource"), context.get("searchedOn")
    dated = (w.get("freshness") or {}).get("newestLine")
    if newest and searched and dated and dated.get("EN"):
        try:
            nd, sd = date.fromisoformat(str(newest)), date.fromisoformat(str(searched))
        except ValueError:
            nd = sd = None
        if nd and sd:
            en = str(dated["EN"]).format(date=_say_date(nd, "EN", r), today=_say_date(sd, "EN", r))
            km = str(dated.get("KM") or dated["EN"]).format(date=_say_date(nd, "KM", r), today=_say_date(sd, "KM", r))
            out.append(f"_{en}_\n\n_{km}_")
    sources = context.get("sources") or []
    caution = (w.get("trust") or {}).get("caution")
    if sources and caution:
        cited = {int(n) for c in _CITES.findall(answer) for n in re.findall(r"\d+", c)}
        used = [s for s in sources if int(s.get("n") or 0) in cited] or sources
        if all(s.get("trust") in ("NEUTRAL", "LOW") for s in used):  # a source with no level (older turn): no line
            out.append(_line(caution))
    return [x for x in out if x not in answer]


def _pattern(texts: dict[str, Any]) -> str:
    parts = []
    for key in ("EN", "KM"):
        t = str(texts.get(key) or "")
        if t:
            pat = re.escape(f"_{t}_").replace(re.escape("{year}"), r"\d{3,4}")
            for ph in ("date", "today"):
                pat = pat.replace(re.escape("{" + ph + "}"), r"[^_\n]{1,40}?")
            parts.append(pat)
    return r"\n*".join(parts)


def strip_reader_lines(text: str, r: Rules) -> str:
    """History and titles never carry these lines (they are for the reader, not the answer)."""
    w = r.harness.get("web") or {}
    f = w.get("freshness") or {}
    for texts in (f.get("figuresLine"), f.get("newestLine"), (w.get("trust") or {}).get("caution")):
        if texts:
            text = re.sub(r"\n*" + _pattern(texts), "", text)
    return text
