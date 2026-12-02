""" "Sources disagree" (finalize, WEB and RAG answers): two cited sources give a different number or year for the same
thing → one plain line under the answer naming both ("Sources differ: Wikipedia [1] gives 37 metres, Novotel [2] gives
20 metres."). Code only, no model call; EN + KM. Rules: rules/harness.yaml → sourcesDisagree.

How "the same thing" is decided, for each answer sentence that cites a source and holds a value (a year, or a number
with the word after it: "37 metres" — a bare number is never compared):
1. a source sentence is about it when it shares `minSharedWords` content words with the answer sentence;
2. source A backs the value (an about-sentence holds it); source B, another cited source, has an about-sentence with a
   value of the same kind (year / same unit word) that differs by more than `tolerance` and does not hold the value;
3. the words right around the value (`windowWords` each side) and around B's value share `minWindowShared` content
   words, so "built in 1958" is not set against "independence in 1953" in the same sentence.
At most `maxLines` lines; the first disagreement found in reading order.

Also (owner QA 2026-12-02, the monument answer said 37 m, then quoted the same source as saying 20 m):
- `checkOneSource`: one cited source holds two different values for the thing in different sentences → lineOneSource;
- `checkAnswer`: the answer itself gives two different measured values (never years: a history answer has many) for
  the same thing in two sentences that share `answerMinSharedWords` content words, with `answerMinWindowShared` words
  around the values in common → lineAnswer."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from app.harness.sentences import CITATION, SENT_END, content_words, normalize_number
from app.harness.verify import _NUM, _UNIT, _YEAR
from app.rules.models import Rules

_TOKEN = re.compile(r"[\w'’.,%-]+", re.UNICODE)


def cfg(r: Rules) -> dict[str, Any]:
    return r.harness.get("sourcesDisagree") or {}


@dataclass(frozen=True)
class Value:
    kind: str  # YEAR | NUMBER:<unit word>
    value: str  # normalized ("4900", "37", "1958", "15%")
    shown: str  # as written, with its unit ("37 metres")
    near: frozenset[str]  # content words around it


@dataclass(frozen=True)
class Disagreement:
    a: int
    b: int
    x: str
    y: str
    kind: str = "SOURCES"  # SOURCES (two sources) | ONE_SOURCE (a == b) | ANSWER (the answer itself; a, b may be 0)
    more: tuple[tuple[int, str], ...] = ()  # further sources with yet another value: (n, value as written)


def _unit_map(c: dict[str, Any]) -> dict[str, str]:
    """ "kilometres", "kilometers", "km" → "km" (sourcesDisagree.units); a unit word not listed stays itself."""
    return {str(w).casefold(): str(k) for k, ws in (c.get("units") or {}).items() for w in [k, *(ws or [])]}


def _thing_map(c: dict[str, Any]) -> dict[str, str]:
    return {str(w).casefold(): str(k) for k, ws in (c.get("thingWords") or {}).items() for w in [k, *(ws or [])]}


def _words(text: str, things: dict[str, str] | None = None) -> set[str]:
    """Content words, no numbers, with "long" / "length" / "longest" as one word (sourcesDisagree.thingWords)."""
    t = things or {}
    return {t.get(w, w) for w in content_words(text) if not w[0].isdigit()}


def _values(
    sentence: str, window: int, units: dict[str, str] | None = None, things: dict[str, str] | None = None
) -> list[Value]:
    toks = [m for m in _TOKEN.finditer(sentence)]
    out = []
    for m in _NUM.finditer(sentence):
        raw = m.group(0)
        if _YEAR.fullmatch(raw):
            kind, shown = "YEAR", raw
        else:
            u = _UNIT.match(sentence, m.end())
            if not u:
                continue  # a bare number: what it counts is unknown, never compared
            unit = u.group(1).lower()
            kind, shown = f"NUMBER:{(units or {}).get(unit, unit)}", f"{raw} {u.group(1)}"
        i = next((k for k, t in enumerate(toks) if t.start() <= m.start() < t.end()), 0)
        around = " ".join(t.group(0) for t in toks[max(0, i - window) : i + window + 1])
        near = frozenset(_words(around, things)) - {shown.split()[-1].lower()}
        out.append(Value(kind, normalize_number(raw.rstrip("%")) + ("%" if raw.endswith("%") else ""), shown, near))
    return out


def _differ(x: str, y: str, tol: float) -> bool:
    try:
        a, b = float(x.rstrip("%")), float(y.rstrip("%"))
    except ValueError:
        return x != y
    return abs(a - b) > max(abs(a), abs(b)) * tol


def find(answer: str, sources: list[dict[str, Any]], r: Rules) -> list[Disagreement]:
    c = cfg(r)
    if not c:
        return []
    if c.get("checkAnswer"):
        found = _in_answer(answer, c)
        if found:
            return found[: int(c.get("maxLines", 1))]
    if not sources:
        return []
    need = int(c.get("minSharedWords", 2))
    window = int(c.get("windowWords", 6))
    near_need = int(c.get("minWindowShared", 1))
    tol = float(c.get("tolerance", 0.01))
    units, things = _unit_map(c), _thing_map(c)
    by_n = {int(s.get("n") or 0): str(s.get("text") or s.get("snippet") or "") for s in sources}
    cited_all = [n for m in CITATION.finditer(answer) for n in (int(x) for x in re.findall(r"\d+", m.group(1)))]
    cited = [n for n in dict.fromkeys(cited_all) if n in by_n]
    if c.get("checkOneSource") and cited:
        found = _in_one_source(answer, cited, by_n, c)
        if found:
            return found[: int(c.get("maxLines", 1))]
    # live 2026-12-02 (Mekong: 4,909 km [1], 4,350 km [2], 4,000 km [4]; the answer cited [2]): with compareUncited
    # the answer's value is compared with every source that was read, cited or not
    pool = list(by_n) if c.get("compareUncited") else cited
    if not cited or len(pool) < 2:
        return []
    src_sents = {n: [s for s in SENT_END.split(by_n[n]) if s.strip()] for n in pool}
    out: list[Disagreement] = []
    seen: set[tuple[str, str]] = set()
    for sent in SENT_END.split(answer):
        if not CITATION.search(sent):
            continue
        plain = CITATION.sub(" ", sent)
        thing = _words(plain, things)
        for v in _values(plain, window, units, things):
            backers = [
                n
                for n in pool
                for s in src_sents[n]
                if any(x.value == v.value for x in _values(s, window, units, things))
            ]
            backers = list(dict.fromkeys(backers))
            if not backers:
                continue
            others: list[tuple[int, Value]] = []
            for b in pool:
                if b in backers:
                    continue
                for k, s in enumerate(src_sents[b]):
                    # the sentence, with the one before it ("The Mekong is a river … It is … 4,909 km long")
                    about = _words(s, things) | (_words(src_sents[b][k - 1], things) if k else set())
                    if len(thing & about) < need:
                        continue
                    other = next(
                        (
                            x
                            for x in _values(s, window, units, things)
                            if x.kind == v.kind
                            and _differ(x.value, v.value, 0.0 if v.kind == "YEAR" else tol)  # a year is exact
                            and len(x.near & v.near) >= near_need
                        ),
                        None,
                    )
                    if other:
                        others.append((b, other))
                        break
            others = [(b, o) for b, o in others if (v.value, o.value) not in seen]
            if others:
                for _b, o in others:
                    seen.add((v.value, o.value))
                (b0, o0), rest = others[0], others[1:]
                out.append(Disagreement(backers[0], b0, v.shown, o0.shown, more=tuple((b, o.shown) for b, o in rest)))
                if len(out) >= int(c.get("maxLines", 1)):
                    return out
    return out


def _swap_cite(cite: str, a: int, b: int) -> str:
    ns = [int(x) for x in re.findall(r"\d+", cite)]
    if a not in ns:
        return cite
    ns = list(dict.fromkeys(b if n == a else n for n in ns))
    return f"[{', '.join(map(str, ns))}]"


def prefer_trusted(answer: str, sources: list[dict[str, Any]], r: Rules) -> str:
    """When the sources differ on a value and no source backing the answer's value is HIGH trust while one that
    disagrees is, the answer gives the HIGH-trust value with its citation (sourcesDisagree.preferTrusted; live
    2026-12-02: 4,350 km from atlas.co over Wikipedia's 4,909 km). The differ line then names the others."""
    c = cfg(r)
    if not c.get("preferTrusted"):
        return answer
    trust = {int(s.get("n") or 0): str(s.get("trust") or "") for s in sources}
    high = set(c.get("trustedLevels") or ["HIGH"])
    for d in find(answer, sources, r):
        if d.kind != "SOURCES" or trust.get(d.a) in high:
            continue
        pick = next(((b, y) for b, y in [(d.b, d.y), *d.more] if trust.get(b) in high), None)
        if not pick:
            continue
        b, y = pick
        num_x, num_y = d.x.split()[0], y.split()[0]
        # every place the answer gives the old value (any spelling of its unit), and its citation of the old source
        rx = re.compile(rf"(?<![\w.,]){re.escape(num_x)}(?=\s+[A-Za-z])")
        out = rx.sub(num_y, answer)
        return CITATION.sub(lambda m, a=d.a, b=b: _swap_cite(m.group(0), a, b), out)
    return answer


def _cites_of(sentence: str) -> list[int]:
    return [int(x) for m in CITATION.finditer(sentence) for x in re.findall(r"\d+", m.group(1))]


def _in_answer(answer: str, c: dict[str, Any]) -> list[Disagreement]:
    window = int(c.get("windowWords", 6))
    need = int(c.get("answerMinSharedWords", 3))
    near_need = int(c.get("answerMinWindowShared", 2))
    tol = float(c.get("tolerance", 0.01))
    sents = [s for s in SENT_END.split(answer) if s.strip()]
    vals = [(CITATION.sub(" ", s), _values(CITATION.sub(" ", s), window), _cites_of(s)) for s in sents]
    for i, (pi, vi, ci) in enumerate(vals):
        ti = {w for w in content_words(pi) if not w[0].isdigit()}
        for pj, vj, cj in vals[i + 1 :]:
            if len(ti & {w for w in content_words(pj) if not w[0].isdigit()}) < need:
                continue
            for v in vi:
                if v.kind == "YEAR":
                    continue
                other = next(
                    (
                        x
                        for x in vj
                        if x.kind == v.kind and _differ(x.value, v.value, tol) and len(x.near & v.near) >= near_need
                    ),
                    None,
                )
                if other and not any(x.value == other.value for x in vi):
                    return [Disagreement(ci[0] if ci else 0, cj[0] if cj else 0, v.shown, other.shown, "ANSWER")]
    return []


def _in_one_source(answer: str, cited: list[int], by_n: dict[int, str], c: dict[str, Any]) -> list[Disagreement]:
    window = int(c.get("windowWords", 6))
    need = int(c.get("minSharedWords", 2))
    near_need = int(c.get("answerMinWindowShared", 2))
    tol = float(c.get("tolerance", 0.01))
    for sent in SENT_END.split(answer):
        mine = [n for n in _cites_of(sent) if n in by_n]
        if not mine:
            continue
        plain = CITATION.sub(" ", sent)
        thing = {w for w in content_words(plain) if not w[0].isdigit()}
        for v in _values(plain, window):
            if v.kind == "YEAR":
                continue
            for n in mine:
                ss = [s for s in SENT_END.split(by_n[n]) if s.strip()]
                if not any(x.value == v.value for s in ss for x in _values(s, window)):
                    continue  # this source does not back the value
                for s in ss:
                    if len(thing & content_words(s)) < need:
                        continue
                    xs = _values(s, window)
                    if any(x.value == v.value for x in xs):
                        continue
                    other = next(
                        (
                            x
                            for x in xs
                            if x.kind == v.kind and _differ(x.value, v.value, tol) and len(x.near & v.near) >= near_need
                        ),
                        None,
                    )
                    if other:
                        return [Disagreement(n, n, v.shown, other.shown, "ONE_SOURCE")]
    return []


def _name(n: int, sources: list[dict[str, Any]]) -> str:
    s = next((x for x in sources if int(x.get("n") or 0) == n), {})
    label = str(s.get("siteName") or s.get("title") or "A source").strip()
    return f"{label} [{n}]"


def lines(answer: str, sources: list[dict[str, Any]], r: Rules) -> list[str]:
    """The reader lines, EN and KM in italics like the other reader lines (stripped from history)."""
    text = cfg(r).get("line") or {}
    if not text.get("EN"):
        return []
    out = []
    for d in find(answer, sources, r):
        vals = {"a": _name(d.a, sources), "b": _name(d.b, sources), "x": d.x, "y": d.y}
        key = {"ONE_SOURCE": "lineOneSource", "ANSWER": "lineAnswer"}.get(d.kind, "line")
        many = cfg(r).get("lineMany") or {}
        if d.more and many.get("EN"):  # three or more values: every source named, in one line
            pairs = [(d.a, d.x), (d.b, d.y), *d.more]
            for lang in ("EN", "KM"):
                sep = str((many.get("separator") or {}).get(lang) or ", ")
                vals[f"list{lang}"] = sep.join(
                    str(many.get("item") or "{name} gives {value}").format(name=_name(n, sources), value=v)
                    if lang == "EN"
                    else str(many.get("itemKM") or many.get("item") or "{name} {value}").format(
                        name=_name(n, sources), value=v
                    )
                    for n, v in pairs
                )
            en = str(many["EN"]).format(list=vals["listEN"])
            km = str(many.get("KM") or many["EN"]).format(list=vals["listKM"])
            out.append(f"_{en}_\n\n_{km}_")
            continue
        t = cfg(r).get(key) or text
        en = str(t["EN"]).format(**vals)
        km = str(t.get("KM") or t["EN"]).format(**vals)
        out.append(f"_{en}_\n\n_{km}_")
    return out


def strip(text: str, r: Rules) -> str:
    """History and titles never carry the line."""
    for name in ("line", "lineOneSource", "lineAnswer", "lineMany"):
        t = cfg(r).get(name) or {}
        for key in ("EN", "KM"):
            s = str(t.get(key) or "")
            if s:
                pat = re.escape(f"_{s}_")
                for ph in ("a", "b", "x", "y", "list"):
                    pat = pat.replace(re.escape("{" + ph + "}"), r"[^_\n]{1,200}?")
                text = re.sub(r"\n*" + pat, "", text)
    return text
