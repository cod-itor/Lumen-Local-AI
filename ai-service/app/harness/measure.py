"""One measurable fact, written by code (live 2026-12-02). "how tall is the Independence Monument", "how long is the
Mekong", "when was Angkor Wat built": a 3B model mixes up which source gave which number ("4,909 km [3]" where [3]
says 4,350), names the wrong sites and counts sources. When the read sources hold values for the quantity asked, code
writes the headline sentence with the value of the best group of agreeing sources and their [n]; one line under the
answer names the other values; the model keeps at most two sentences of context, none with a value of the quantity
and none about the sources.

How a source value counts for the quantity (the same-thing test): its unit is of the quantity's dimension (or, for a
population, a bare number next to the cue), a cue word ("tall", "length" …) is within `window` words, no exclude word
("base", "width" …) within `excludeWindow` words, and the sentence or the one before names the subject. Values are
compared after unit conversion, within `tolerance`. Rules: rules/harness.yaml → measure."""

from __future__ import annotations

import functools
import math
import re
from dataclasses import dataclass, field
from typing import Any

from app.harness.sentences import CITATION, SENT_END, content_words

_NUM = r"(?<![\w.,])\d{1,3}(?:,\d{3})+(?:\.\d+)?|(?<![\w.,])\d+(?:\.\d+)?"
_YEAR = re.compile(r"(?<![\w.,])(1[0-9]{3}|20[0-9]{2})(?![\w,]|\.\d|\s*(?:km|m|ft|kg|people|metres|meters)\b)")
_WORD = re.compile(r"[\w'’-]+", re.UNICODE)
_ARTICLE = re.compile(r"^(the|a|an)\s+", re.IGNORECASE)


@dataclass
class Value:
    n: int  # source number
    base: float  # in the dimension's base unit (a year: the year)
    shown: str  # as written in the source ("4,909 km")


@dataclass
class Core:
    text: str  # the answer: the code headline, then the model's kept context sentences
    other: list[Value] = field(default_factory=list)  # one value of each other group
    cites: list[int] = field(default_factory=list)


def cfg(r: Any) -> dict[str, Any]:
    return r.harness.get("measure") or {}


@functools.lru_cache(maxsize=256)
def _rx(pattern: str) -> re.Pattern[str]:
    return re.compile(pattern)


def question(original: str, english: str, r: Any) -> dict[str, Any] | None:
    """{quantity, subject?, other?, verb?, noun?, template?} for a one-measurable-fact question; None otherwise."""
    c = cfg(r)
    if not c.get("enabled"):
        return None
    for text in dict.fromkeys(t.strip() for t in (english, original) if t and t.strip()):
        for q in c.get("questions") or []:
            m = _rx(str(q["pattern"])).search(text)
            if m:
                g = {k: v.strip() for k, v in m.groupdict().items() if v and v.strip()}
                out: dict[str, Any] = {"quantity": str(q["quantity"]), **g}
                if q.get("template"):
                    out["template"] = str(q["template"])
                return out
    for quantity, pats in (c.get("khmerQuantities") or {}).items():
        if any(_rx(str(p)).search(original or "") for p in pats or []):
            return {"quantity": str(quantity)}
    return None


# ---------------------------------------------------------------- values in a text


def _units(c: dict[str, Any], dimension: str) -> list[tuple[str, float]]:
    out = []
    for unit in (c.get("dimensions") or {}).get(dimension, {}).values():
        for w in unit.get("words") or []:
            out.append((str(w), float(unit.get("factor") or 1)))
    return sorted(out, key=lambda x: len(x[0]), reverse=True)


@functools.lru_cache(maxsize=64)
def _value_rx(unit_words: tuple[str, ...], mults: tuple[str, ...], unitless: bool) -> re.Pattern[str]:
    alts = "|".join(re.escape(w).replace(r"\ ", r"\s{1,2}") for w in unit_words) or r"(?!x)x"
    mult = "|".join(mults) or r"(?!x)x"
    unit = rf"(?P<unit>{alts})(?![A-Za-z²0-9])"
    tail = rf"(?:[\s-]*{unit})?" if unitless else rf"[\s-]*{unit}"
    return re.compile(rf"(?P<num>{_NUM})(?:\s*(?P<mult>{mult})\b)?{tail}", re.IGNORECASE)


def values_in(sentence: str, quantity: str, info: dict[str, Any], r: Any) -> list[tuple[re.Match[str], float]]:
    """Every value of the quantity's dimension in the sentence, with its value in the base unit (no context test)."""
    c = cfg(r)
    q = (c.get("quantities") or {}).get(quantity) or {}
    dim = str(q.get("dimension") or "")
    if dim == "year":
        return [(m, float(m.group(1))) for m in _YEAR.finditer(sentence)]
    mults = {str(k).lower(): float(v) for k, v in (c.get("multipliers") or {}).items()}
    if dim == "count":
        noun = str(info.get("noun") or "").strip()
        if not noun:
            return []
        stem = re.escape(noun.split()[-1][:5])
        rx = re.compile(rf"(?P<num>{_NUM})\s+(?:[\w-]+\s+)?(?P<unit>{stem}\w*)", re.IGNORECASE)
        return [(m, _num(m.group("num"))) for m in rx.finditer(sentence)]
    units = _units(c, dim)
    rx = _value_rx(tuple(w for w, _ in units), tuple(mults), bool(q.get("unitless")))
    factors = {re.sub(r"\s+", " ", w.lower()): f for w, f in units}
    out = []
    for m in rx.finditer(sentence):
        if _YEAR.fullmatch(m.group("num")) and not m.group("unit") and not m.group("mult"):
            continue  # a bare year is never a population
        unit = re.sub(r"\s+", " ", (m.group("unit") or "").lower())
        f = factors.get(unit, 1.0)
        mult = mults.get((m.group("mult") or "").lower(), 1.0)
        out.append((m, _num(m.group("num")) * mult * f))
    return out


def _num(raw: str) -> float:
    try:
        return float(raw.replace(",", ""))
    except ValueError:
        return math.nan


def _near(sentence: str, start: int, end: int, k: int) -> list[str]:
    before = _WORD.findall(sentence[:start])[-k:] if k else []
    after = _WORD.findall(sentence[end:])[:k] if k else []
    return [w.casefold() for w in before + after]


def _cue(word: str, cue: str) -> bool:
    """ "stretches" for "stretch", "starting" for "started": a cue matches its word forms (first five letters)."""
    return word.startswith(cue) or (len(cue) >= 5 and len(word) >= 5 and word[:5] == cue[:5])


def _subject_words(info: dict[str, Any]) -> set[str]:
    return content_words(_ARTICLE.sub("", str(info.get("subject") or "")))


def candidates(sources: list[dict[str, Any]], info: dict[str, Any], r: Any, *, strict: bool = False) -> list[Value]:
    """The first value of the asked quantity in each source that passes the same-thing test. `strict` (the other-values
    line): the subject must be named in the value's own sentence, not only in the one before it."""
    c = cfg(r)
    quantity = str(info.get("quantity") or "")
    q = (c.get("quantities") or {}).get(quantity) or {}
    if not q:
        return []
    cues = {str(w).casefold() for w in q.get("cues") or []}
    if quantity == "year" and info.get("verb"):
        cues.add(str(info["verb"]).casefold()[:5])
    exclude = {str(w).casefold() for w in q.get("exclude") or []}
    win, ex_win = int(c.get("window", 7)), int(c.get("excludeWindow", 4))
    subj = _subject_words(info)
    need = math.ceil(len(subj) * float(c.get("minSubjectShare", 0.5))) if subj else 0
    out: list[Value] = []
    for s in sources:
        n = int(s.get("n") or 0)
        text = str(s.get("text") or s.get("snippet") or "")
        sents = [x for x in SENT_END.split(text) if x.strip()]
        found = None
        for i, sent in enumerate(sents):
            about = content_words(sent) | (content_words(sents[i - 1]) if i and not strict else set())
            if need and len(subj & about) < need:
                continue
            for m, base in values_in(sent, quantity, info, r):
                if math.isnan(base):
                    continue
                near = _near(sent, m.start(), m.end(), win)
                if cues and not any(_cue(w, cue) for w in near for cue in cues):
                    continue
                if any(w in exclude for w in _near(sent, m.start(), m.end(), ex_win)):
                    continue
                found = Value(n, base, " ".join(m.group(0).split()))
                break
            if found:
                break
        if found:
            out.append(found)
    return out


def groups(values: list[Value], trust: dict[int, str], r: Any, exact: bool = False) -> list[list[Value]]:
    """Values within `tolerance` of each other are one group (a year is exact); best first: a HIGH-trust source,
    then the most sources, then the lowest source number."""
    tol = 0.0 if exact else float(cfg(r).get("tolerance", 0.01))
    out: list[list[Value]] = []
    for v in values:
        for g in out:
            ref = g[0].base
            if abs(v.base - ref) <= max(abs(v.base), abs(ref)) * tol:
                g.append(v)
                break
        else:
            out.append([v])

    def key(g: list[Value]) -> tuple[int, int, int]:
        return (0 if any(trust.get(v.n) == "HIGH" for v in g) else 1, -len({v.n for v in g}), min(v.n for v in g))

    for g in out:  # the group's shown value: its HIGH-trust source first, then the lowest number
        g.sort(key=lambda v: (0 if trust.get(v.n) == "HIGH" else 1, v.n))
    return sorted(out, key=key)


# ---------------------------------------------------------------- the answer


def _subject_as_written(subject: str, sources: list[dict[str, Any]]) -> str:
    """ "the independence monument" → "The Independence Monument" as a source writes it."""
    m = _ARTICLE.match(subject)
    core = subject[m.end() :] if m else subject
    article = (m.group(1).lower() + " ") if m else ""
    rx = re.compile(r"\b" + r"\s+".join(re.escape(w) for w in core.split()) + r"\b", re.IGNORECASE)
    for s in sources:
        hit = rx.search(str(s.get("text") or ""))
        if hit:
            core = hit.group(0)
            break
    out = f"{article}{core}".strip()
    return out[:1].upper() + out[1:]


def headline(info: dict[str, Any], group: list[Value], sources: list[dict[str, Any]], r: Any) -> str:
    c = cfg(r)
    q = (c.get("quantities") or {}).get(str(info["quantity"])) or {}
    cites = sorted({v.n for v in group})
    values = {
        "value": group[0].shown,
        "verb": str(info.get("verb") or c.get("yearVerb") or "built"),
        "Other": _subject_as_written(str(info["other"]), sources) if info.get("other") else "",
    }
    if info.get("subject"):
        template = str(info.get("template") or q.get("template") or "{Subject}: {value}")
        values["Subject"] = _subject_as_written(str(info["subject"]), sources)
        if "{Other}" in template and not values["Other"]:
            template = str(q.get("noSubject") or "{value}")
    else:
        template = str(q.get("noSubject") or "{value}")
    text = template.format(**values).strip()
    text = text[:1].upper() + text[1:]
    return f"{text} [{', '.join(map(str, cites))}]."


def _talk(sentence: str, sources: list[dict[str, Any]], r: Any) -> bool:
    if any(_rx(str(p)).search(sentence) for p in cfg(r).get("sourceTalk") or []):
        return True
    low = sentence.casefold()
    for s in sources:  # a site's own name next to a citation ("agatetravel.com [1]", "Wikipedia [2]")
        name = str(s.get("siteName") or "").casefold().strip()
        if len(name) >= 4 and re.search(re.escape(name) + r"\s*\[\d", low):
            return True
    return False


def _context(text: str, info: dict[str, Any], sources: list[dict[str, Any]], r: Any) -> list[str]:
    """The model's sentences that may stay next to the headline: no value of the quantity, no source talk; at most
    maxContextSentences. A citation to a source that shares fewer than two content words with the sentence goes."""
    c = cfg(r)
    quantity = str(info["quantity"])
    by_n = {int(s.get("n") or 0): content_words(str(s.get("text") or s.get("snippet") or "")) for s in sources}
    out: list[str] = []
    from app.harness.answer_format import _blocks, _prose, sentences

    for kind, lines in _blocks(text):
        if kind not in ("para", "list"):
            continue
        for line in lines:
            body = re.sub(r"^\s*(?:[-*+]|\d{1,3}[.)])\s+", "", line)
            for sent in sentences(_prose(body)):
                plain = CITATION.sub(" ", sent)
                if values_in(plain, quantity, info, r) or _talk(sent, sources, r):
                    continue
                words = content_words(plain)

                def keep_cite(m: re.Match[str], words: set[str] = words) -> str:
                    ns = [int(x) for x in re.findall(r"\d+", m.group(1))]
                    ok = [n for n in ns if len(words & by_n.get(n, set())) >= 2]
                    return f"[{', '.join(map(str, ok))}]" if ok else ""

                sent = re.sub(r"[ \t]+([.,!?;:])", r"\1", re.sub(r"[ \t]{2,}", " ", CITATION.sub(keep_cite, sent)))
                if len(words) >= 3:
                    out.append(sent.strip())
                if len(out) >= int(c.get("maxContextSentences", 2)):
                    return out
    return out


def build(text: str, info: dict[str, Any] | None, sources: list[dict[str, Any]], r: Any) -> Core | None:
    """The answer with a code headline, or None (no quantity asked, or no source holds a value for it)."""
    if not info or not cfg(r).get("enabled") or not sources:
        return None
    found = candidates(sources, info, r)
    if not found:
        return None
    trust = {int(s.get("n") or 0): str(s.get("trust") or "") for s in sources}
    q = (cfg(r).get("quantities") or {}).get(str(info.get("quantity"))) or {}
    year = q.get("dimension") == "year"
    gs = groups(found, trust, r, exact=year)
    head = headline(info, gs[0], sources, r)
    rest = _context(text, info, sources, r)
    body = head + ("\n\n" + " ".join(rest) if rest else "")
    return Core(body, _others(gs, sources, info, r, year), sorted({v.n for v in gs[0]}))


def _others(
    gs: list[list[Value]], sources: list[dict[str, Any]], info: dict[str, Any], r: Any, year: bool
) -> list[Value]:
    """The other-values line names a value only when it passes the strict same-thing test and its source does not
    also give the headline value anywhere (live 2026-12-02: agatetravel.com says both "37-metre" and "20 meter";
    when in doubt, say nothing). Values in another unit are shown in the headline's unit with the original in
    brackets ("about 4,000 km (2,500 miles)")."""
    if len(gs) < 2:
        return []
    tol = 0.0 if year else float(cfg(r).get("tolerance", 0.01))
    head = gs[0][0]
    strict = {(v.n, v.base) for v in candidates(sources, info, r, strict=True)}
    by_n = {int(s.get("n") or 0): str(s.get("text") or s.get("snippet") or "") for s in sources}
    quantity = str(info.get("quantity") or "")

    def holds_head(n: int) -> bool:
        return any(
            abs(b - head.base) <= max(abs(b), abs(head.base)) * tol
            for _, b in values_in(by_n.get(n, ""), quantity, info, r)
        )

    out = []
    for g in gs[1:]:
        v = next((x for x in g if (x.n, x.base) in strict and not holds_head(x.n)), None)
        if v is not None:
            out.append(v if year else _in_unit(v, head, quantity, info, r))
    return out


def _unit_of(shown: str, quantity: str, info: dict[str, Any], r: Any) -> tuple[str, float] | None:
    hits = values_in(shown, quantity, info, r)
    if not hits or not hits[0][0].group("unit"):
        return None
    m, base = hits[0]
    num = _num(m.group("num")) * float((cfg(r).get("multipliers") or {}).get((m.group("mult") or "").lower(), 1.0))
    return (m.group("unit"), base / num) if num else None


def _in_unit(v: Value, head: Value, quantity: str, info: dict[str, Any], r: Any) -> Value:
    """ "2,500 miles" beside a headline in km → "about 4,000 km (2,500 miles)", rounded to the original's precision."""
    hu, vu = _unit_of(head.shown, quantity, info, r), _unit_of(v.shown, quantity, info, r)
    if not hu or not vu or abs(hu[1] - vu[1]) <= 1e-9 * max(hu[1], vu[1]):
        return v
    value = v.base / hu[1]
    digits = re.sub(r"[^\d]", "", re.sub(r"\.\d*$", "", v.shown.split()[0])) or "0"
    sig = max(2, len(digits.lstrip("0").rstrip("0")) or 1)
    rounded = round(value, -int(math.floor(math.log10(abs(value)))) + sig - 1) if value else 0.0
    shown_num = f"{rounded:,.0f}" if abs(rounded) >= 10 or rounded == int(rounded) else f"{rounded:,.1f}"
    about = str(cfg(r).get("aboutWord") or "about")
    return Value(v.n, v.base, f"{about} {shown_num} {hu[0]} ({v.shown})")


def other_line(core: Core, sources: list[dict[str, Any]], r: Any) -> str | None:
    """ "Other sources give a different value: atlas.co [3] gives 4,350 km." EN + KM, in italics like the other
    reader lines (stripped from history)."""
    t = cfg(r).get("otherLine") or {}
    if not core.other or not t.get("EN"):
        return None
    names = {int(s.get("n") or 0): str(s.get("siteName") or s.get("title") or "A source").strip() for s in sources}
    parts = {}
    for lang, key in (("EN", "item"), ("KM", "itemKM")):
        item = str(t.get(key) or t.get("item") or "{name} [{n}] gives {value}")
        sep = str((t.get("separator") or {}).get(lang) or "; ")
        parts[lang] = sep.join(item.format(name=names.get(v.n, "A source"), n=v.n, value=v.shown) for v in core.other)
    en = str(t["EN"]).format(list=parts["EN"])
    km = str(t.get("KM") or t["EN"]).format(list=parts["KM"])
    return f"_{en}_\n\n_{km}_"


def strip(text: str, r: Any) -> str:
    """History and titles never carry the line."""
    t = cfg(r).get("otherLine") or {}
    for key in ("EN", "KM"):
        s = str(t.get(key) or "")
        if s:
            pat = re.escape(f"_{s}_").replace(re.escape("{list}"), r"[^_\n]{1,400}?")
            text = re.sub(r"\n*" + pat, "", text)
    return text
