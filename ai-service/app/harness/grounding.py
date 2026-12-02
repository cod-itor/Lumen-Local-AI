"""Grounding verifier for RAG/WEB answers (HARNESS.md §10.2, AI_SERVICE.md §8.2).

Steps: validate/remove citations → split sentences → factual sentences → lexical + semantic support per source →
number and quote checks → citation repairs (auto-fix, auto-cite) → level. Offsets are computed last, on the final text,
in UTF-16 code units.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from app.harness.normalize import normalize
from app.harness.sentences import (
    BULLET,
    CITATION,
    KHMER_RUN,
    content_words,
    numbers,
    plain,
    split_spans,
    utf16,
    words,
)
from app.models.embeddings import dot, embed, query_text

_QUOTE = re.compile(r"\"([^\"]+)\"|“([^”]+)”|«([^»]+)»")
_PUNCT = re.compile(r"[^\w\s]", re.UNICODE)
_END_PUNCT = re.compile(r"([.!?។៕:;]+)\s*$")


@dataclass
class Source:
    n: int
    text: str
    embedding: list[float] | None
    windows: list[set[str]] = field(default_factory=list)
    numbers: set[str] = field(default_factory=set)
    norm: str = ""
    sentences: list[str] = field(default_factory=list)


def _prepare_source(n: int, text: str, emb: list[float] | None, cfg: dict[str, Any]) -> Source:
    spans = split_spans(text)
    sents = [text[a:b] for a, b in spans] or [text]
    w = int(cfg.get("sourceWindowSentences", 3))
    windows = [content_words(" ".join(sents[i : i + w])) for i in range(max(1, len(sents) - w + 1))]
    nums = numbers(text)
    for word, value in (cfg.get("numberWords") or {}).items():
        if re.search(rf"\b{word}\b", text, re.IGNORECASE):
            nums.add(str(value))
    return Source(n=n, text=text, embedding=emb, windows=windows, numbers=nums, norm=_norm_quote(text), sentences=sents)


_NAME = re.compile(r"[A-Za-z][\w'-]*")


def _stems(text: str, size: int) -> set[str]:
    return {w[:size] for w in content_words(text) if not w[0].isdigit()}


def _names(text: str) -> set[str]:
    """Capitalised words after the first one: the names a supporting sentence must also carry."""
    toks = _NAME.findall(text)
    return {w.casefold() for i, w in enumerate(toks) if i > 0 and w[0].isupper()}


def _sentence_numbers(text: str, cfg: dict[str, Any]) -> set[str]:
    nums = numbers(text)
    for word, value in (cfg.get("numberWords") or {}).items():
        if re.search(rf"\b{word}\b", text, re.IGNORECASE):
            nums.add(str(value))
    return nums


def _sentence_support(p: str, src: Source, cfg: dict[str, Any]) -> float:
    """Item 2 (entailment-lite): the stem share of the best single source sentence that carries every number and
    every name of the answer sentence and agrees on negation; 0.0 when none does. Tried only when the window
    lexical and semantic scores both fail. Rules: rules/harness.yaml → grounding.sentenceSupport."""
    sc = cfg.get("sentenceSupport") or {}
    if not sc.get("enabled", False):
        return 0.0
    size = int(sc.get("stemLength", 5))
    st = _stems(p, size)
    if len(st) < int(sc.get("minStems", 3)):
        return 0.0
    neg_words = {str(w).casefold() for w in sc.get("negationWords") or []}

    def negated(t: str) -> bool:
        return any(w.casefold() in neg_words or w.casefold().endswith("n't") for w in _NAME.findall(t))

    nums, names, neg = _sentence_numbers(p, cfg), _names(p), negated(p)
    best = 0.0
    for sent in src.sentences:
        sp = plain(sent)
        if nums - _sentence_numbers(sp, cfg):
            continue
        if names - {w.casefold() for w in _NAME.findall(sp)}:
            continue
        if negated(sp) != neg:
            continue
        best = max(best, len(st & _stems(sp, size)) / len(st))
    return best if best >= float(sc.get("minStemShare", 0.6)) else 0.0


def _norm_quote(s: str) -> str:
    return " ".join(_PUNCT.sub(" ", s.lower()).split())


def _numbers(group: str) -> list[int]:
    out = []
    for x in re.findall(r"\d+", group):
        out.append(int(x) if len(x) <= 6 else -1)  # an absurdly long number is simply not a source
    return out


def _cites(sentence: str, count: int) -> list[int]:
    out: list[int] = []
    for m in CITATION.finditer(sentence):
        for n in _numbers(m.group(1)):
            if 1 <= n <= count and n not in out:
                out.append(n)
    return out


_CODE = re.compile(r"```.*?(?:```|\Z)|`[^`\n]+`", re.DOTALL)
_ONE = r"\[\d+(?:\s*,\s*\d+)*\]"
# A run of citations: `[1][2]`, `[1] [3]`. Not preceded by a letter or digit, so `m[0][1]` in prose is left alone.
_CITE_RUN = re.compile(rf"([ \t]*)(?<!\w)({_ONE}(?:[ \t]*{_ONE})*)")


def remove_invalid(text: str, count: int) -> tuple[str, int]:
    """Step 1–2: `[1][2]` → `[1, 2]`; numbers outside 1..count are removed. Code (fenced or inline) is never
    touched: the old version rewrote `m[0][1]` to `m[1]` inside code blocks and re-spaced `x ? a : b`."""
    removed = 0

    def fix(m: re.Match[str]) -> str:
        nonlocal removed
        keep: list[int] = []
        for n in _numbers(m.group(2)):
            if 1 <= n <= count:
                if n not in keep:
                    keep.append(n)
            else:
                removed += 1
        # A citation that disappears takes the space before it along ("fact [9]." → "fact.").
        return f"{m.group(1)}[{', '.join(map(str, keep))}]" if keep else ""

    out: list[str] = []
    last = 0
    for code in _CODE.finditer(text):
        out.append(_CITE_RUN.sub(fix, text[last : code.start()]))
        out.append(code.group(0))
        last = code.end()
    out.append(_CITE_RUN.sub(fix, text[last:]))
    return "".join(out), removed


def _is_factual(s: str, cfg: dict[str, Any], meta: list[re.Pattern[str]], abstain: str | None) -> bool:
    raw = s.strip()
    if raw.startswith("#") or raw.endswith("?"):
        return False
    p = plain(raw)
    if abstain and _norm_quote(abstain) in _norm_quote(p):
        return False
    low = p.lower().strip()
    if any(m.search(low) for m in meta):
        return False
    khmer_chars = sum(len(r) for r in KHMER_RUN.findall(p))
    en_words = [w for w in words(p) if not KHMER_RUN.fullmatch(w)]
    return len(en_words) >= int(cfg["minFactualWords"]) or khmer_chars >= int(cfg["minFactualKhmerChars"])


def _lexical(sentence_words: set[str], src: Source) -> float:
    if not sentence_words:
        return 0.0
    return max((len(sentence_words & w) / len(sentence_words) for w in src.windows), default=0.0)


def _with_citation(sentence: str, ns: list[int]) -> str:
    """Replace all citations in a sentence by `[n…]`, placed before the final punctuation."""
    body = CITATION.sub("", sentence).rstrip()
    body = re.sub(r"[ \t]+([.,!?;:])", r"\1", body)
    tag = f" [{', '.join(map(str, ns))}]"
    m = _END_PUNCT.search(body)
    return body[: m.start()] + tag + m.group(1) if m else body + tag


def _keep_cites(sentence: str, keep: list[int]) -> str:
    """Each citation of the sentence keeps only `keep` (in place); one left empty goes with the space before it."""

    def fix(m: re.Match[str]) -> str:
        ns = [n for n in _numbers(m.group(1)) if n in keep]
        return f"[{', '.join(map(str, ns))}]" if ns else ""

    out = CITATION.sub(fix, sentence)
    out = re.sub(r"[ \t]+([.,!?;:])", r"\1", re.sub(r"[ \t]{2,}", " ", out))
    return out if CITATION.search(out) else _with_citation(out, keep)


async def verify(
    text: str,
    sources: list[dict[str, Any]],
    embeddings: dict[str, list[float]],
    cfg: dict[str, Any],
    abstain_text: str | None,
) -> tuple[str, dict[str, Any]]:
    count = len(sources)
    text, removed = remove_invalid(text, count)
    srcs = [
        _prepare_source(
            int(s["n"]), s.get("text") or s.get("snippet") or "", embeddings.get(str(s.get("chunkId"))), cfg
        )
        for s in sources
    ]
    meta = [re.compile(p) for p in cfg.get("metaPatterns") or []]

    spans = split_spans(text)
    sentences = [text[a:b] for a, b in spans]
    factual = [i for i, s in enumerate(sentences) if _is_factual(s, cfg, meta, abstain_text)]

    sent_vecs: dict[int, list[float]] = {}
    if factual and any(s.embedding for s in srcs):
        vecs = await embed([query_text(plain(sentences[i])) for i in factual])
        sent_vecs = dict(zip(factual, vecs, strict=True))

    lex_t, sem_t = float(cfg["lexicalSupport"]), float(cfg["semanticSupport"])
    q_min = int(cfg["quoteMinWords"])
    reports: dict[int, dict[str, Any]] = {}
    new_sentences = list(sentences)
    issues_hard = False

    for i in factual:
        s = sentences[i]
        p = plain(s)
        cited = _cites(s, count)
        sw = content_words(p)
        support: dict[int, float] = {}
        for src in srcs:
            lex = _lexical(sw, src)
            sem = dot(sent_vecs[i], src.embedding) if i in sent_vecs and src.embedding else 0.0
            if lex >= lex_t or sem >= sem_t:
                support[src.n] = max(lex / lex_t, sem / sem_t)
        if not support:  # entailment-lite: one source sentence with the same stems, numbers, names and negation
            for src in srcs:
                share = _sentence_support(p, src, cfg)
                if share:
                    support[src.n] = share
        issue: str | None = None
        supported = False
        final_cites = cited
        if cited:
            good = [n for n in cited if n in support]
            if good:
                supported = True
            elif support and cfg.get("autoFixCitations", True):
                best = max(support, key=lambda n: support[n])
                final_cites, supported, issue = [best], True, "INVALID_CITATION"
                new_sentences[i] = _with_citation(s, final_cites)
            else:
                issue = "LOW_SUPPORT"
        elif support and cfg.get("autoCite", True):
            ranked = sorted(support, key=lambda n: support[n], reverse=True)
            if len(ranked) == 1 or support[ranked[0]] > support[ranked[1]]:
                final_cites, supported, issue = [ranked[0]], True, "NO_CITATION"
                new_sentences[i] = _with_citation(s, final_cites)
            else:
                supported, issue = True, None
        else:
            issue = "NO_CITATION"

        nums = numbers(p)
        if nums and len(final_cites) > 1 and cfg.get("citationsHoldNumbers", True):
            # live 2026-12-02: "including [1] and [2], which both cite … 4,350 kilometers" where [1] gives 4,909 km.
            # A cited source holding none of the sentence's numbers, while another cited one holds them, loses its [n].
            holders = [n for n in final_cites if any(x in src.numbers for src in srcs if src.n == n for x in nums)]
            if holders and len(holders) < len(final_cites):
                final_cites, issue = holders, issue or "INVALID_CITATION"
                new_sentences[i] = _keep_cites(new_sentences[i], final_cites)
        backing = [src for src in srcs if src.n in (final_cites or list(support))]
        if supported:
            if nums and not all(any(n in src.numbers for src in backing) for n in nums):
                supported, issue, issues_hard = False, "NUMBER_NOT_IN_SOURCE", True
        if supported:
            for m in _QUOTE.finditer(p):
                q = next(g for g in m.groups() if g)
                if len(q.split()) >= q_min and not any(_norm_quote(q) in src.norm for src in srcs):
                    supported, issue, issues_hard = False, "QUOTE_NOT_IN_SOURCE", True
                    break
        rep: dict[str, Any] = {"index": i, "citations": final_cites, "supported": supported}
        if issue and not (supported and issue in ("NO_CITATION", "INVALID_CITATION")):
            rep["issue"] = issue
        elif issue:
            rep["issue"] = issue  # repaired: noted, still supported
        reports[i] = rep

    # Rebuild the text with the repaired sentences (back to front keeps earlier offsets valid).
    out = text
    for i in sorted(reports, reverse=True):
        if new_sentences[i] != sentences[i]:
            a, b = spans[i]
            out = out[:a] + new_sentences[i] + out[b:]

    if cfg.get("listItemCite", True) and not CITATION.search(out):
        out = _cite_list_items(out, srcs)

    n_fact = len(factual)
    n_ok = sum(1 for r in reports.values() if r["supported"])
    ratio = (n_ok / n_fact) if n_fact else 1.0
    if not n_fact:
        level = "NOT_APPLICABLE"
    elif ratio >= float(cfg["groundedRatio"]) and not issues_hard:
        level = "GROUNDED"
    elif ratio >= float(cfg["partialRatio"]):
        level = "PARTIAL"
    else:
        level = "UNGROUNDED"
    report = {
        "level": level,
        "supportedRatio": round(ratio, 3),
        "sentences": [reports[i] for i in sorted(reports)],
        "removedUrls": 0,
        "removedCitations": removed,
        "hasSpecificFacts": False,
    }
    return out, report


def set_offsets(final_text: str, report: dict[str, Any]) -> None:
    """Sentence spans on the final model-language text, in UTF-16 code units (AI_SERVICE.md §8.2)."""
    spans = split_spans(final_text)
    for s in report.get("sentences") or []:
        i = s["index"]
        a, b = spans[i] if i < len(spans) else (len(final_text), len(final_text))
        s["start"], s["end"] = utf16(final_text, a), utf16(final_text, b)


def is_abstain(text: str, abstain_text: str | None, markers: list[str]) -> bool:
    """F10: the answer contains the mode's abstain sentence (or, when very short, an abstain marker)."""
    t = _norm_quote(normalize(text))
    if abstain_text and _norm_quote(abstain_text) in t:
        return True
    plain_text = BULLET.sub("", text)
    return len(plain_text.split()) <= 25 and any(_norm_quote(m) in t for m in markers)


_ITEM_LINE = re.compile(r"^(\s*(?:[-*+•]|\d{1,3}[.)])\s+)(.+?)\s*$")


def _cite_list_items(text: str, srcs: list[Source]) -> str:
    """A list of short items ("- Solar energy") is not checked sentence by sentence (too few words), so a WEB/RAG
    answer made only of them carried no [n] (owner QA 2026-12-02, "list 5 renewable energy sources"). Each item whose
    content words all stand in one source window gets that source's number (the first such source)."""
    lines = text.split("\n")
    fence = False
    for i, line in enumerate(lines):
        if line.lstrip().startswith(("```", "~~~")):
            fence = not fence
            continue
        m = None if fence else _ITEM_LINE.match(line)
        if not m:
            continue
        words = content_words(plain(m.group(2)))
        if not words:
            continue
        n = next((src.n for src in sorted(srcs, key=lambda x: x.n) if any(words <= w for w in src.windows)), None)
        if n is not None:
            body = m.group(2)
            lines[i] = m.group(1) + _with_citation(body, [n]) if body[-1:] in ".!?" else f"{m.group(1)}{body} [{n}]"
    return "\n".join(lines)


_SENT_SPLIT = re.compile(r"(?<=[.!?])\s+")
_JOINER = re.compile(r"^\W*(?:(?:but|however|though|still|nevertheless|instead)\b\W*)?", re.I)
_MD_MARKS = re.compile(r"[#*_>`|\-]+|\[\d+(?:\s*,\s*\d+)*\]")


def _abstain_rx(abstain_text: str) -> re.Pattern[str] | None:
    words = [w for w in re.split(r"\W+", abstain_text) if w]
    return re.compile(r"\W{1,3}".join(map(re.escape, words)) + r"\W{0,2}", re.I) if words else None


def has_abstain_sentence(text: str, abstain_text: str | None) -> bool:
    rx = _abstain_rx(abstain_text or "")
    return bool(rx and rx.search(text))


def drop_abstain(text: str, abstain_text: str | None, talk: list[re.Pattern[str]], min_words: int) -> str | None:
    """F10a: an answer with the abstain sentence written into it ("I couldn't find this in the search results.
    ## Why …"). The answer without that sentence — and without sentences that only say the sources lack something —
    when at least `min_words` words of it are left; None when it is not a real answer (then the turn abstains).
    Owner QA 2026-12-02: a turn answers or abstains, never both. Code blocks are never touched."""
    rx = _abstain_rx(abstain_text or "")
    if rx is None or not rx.search(text):
        return None
    out: list[str] = []
    fence = False
    for line in text.split("\n"):
        if line.lstrip().startswith(("```", "~~~")):
            fence = not fence
        if fence or line.lstrip().startswith(("```", "~~~")):
            out.append(line)
            continue
        lead = re.match(r"^(\s*(?:[-*+•>]|\d{1,3}[.)])?\s*)", line).group(1)  # type: ignore[union-attr]
        kept: list[str] = []
        changed = False
        for sent in _SENT_SPLIT.split(line[len(lead) :]):
            if rx.search(sent):
                changed = True
                rest = _JOINER.sub("", rx.sub(" ", sent)).strip()
                if len(rest.split()) >= 4:  # "I couldn't find this …, but X" → "X"
                    kept.append(rest[0].upper() + rest[1:])
                continue
            if any(p.search(sent) for p in talk):
                changed = True
                continue
            kept.append(sent)
        if not changed:
            out.append(line)
        elif kept:
            out.append(lead + " ".join(kept))
    while out and (not out[0].strip() or re.match(r"^\s{0,3}#{1,6}\s", out[0])):
        out.pop(0)  # the answer starts with the answer, not with a heading that stood under the abstain sentence
    rest_text = "\n".join(out).strip()
    rest_text = re.sub(r"\n{3,}", "\n\n", rest_text)
    if len(_MD_MARKS.sub(" ", rest_text).split()) < min_words:
        return None
    return rest_text
