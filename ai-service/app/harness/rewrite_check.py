"""Rewrites of the earlier answer that code can check (owner 2026-12-02: "make it shorter" on a web answer came back
longer, 403 → 517 characters, and cited [3] where the earlier answer cited [1][2]).

prepare: the message asks for a SHORTER or SIMPLER version of the earlier answer → the model gets that answer in full,
with its [n], as the text to rewrite (previousAnswer.rewrite.question), and context.rewrite = {kind, earlierChars,
cites}.
finalize: SHORTER must be at most maxRatio.SHORTER × the earlier length, SIMPLER at most maxRatio.SIMPLER ×; the
rewrite may cite only the [n] the earlier answer cited. A miss gets one repair with the reason; a second miss is fixed
by code (other [n] removed, whole sentences cut from the end until it fits), so a longer text is never shown as
"shorter". Rules: rules/harness.yaml → previousAnswer.rewrite."""

from __future__ import annotations

import re
from typing import Any

from app.rules.loader import Rules

_CITE = re.compile(r"\[(\d+)\]")
_CITE_RUN = re.compile(r"\s?\[(\d+)\]")


def cfg(r: Rules) -> dict[str, Any]:
    return (r.harness.get("previousAnswer") or {}).get("rewrite") or {}


def kind(text: str, r: Rules) -> str | None:
    for k in ("SHORTER", "SIMPLER"):
        if any(p.search(text.strip()) for p in r.patterns.get(f"previousAnswer.rewrite.{k}", [])):
            return k
    return "FORMAT" if format_only(text, r) else None


def format_only(text: str, r: Rules) -> bool:
    """ "make it 20 words", "in 3 bullet points", "in one sentence" right after an answer: a length or format the
    message asks for, with no subject of its own (QA 3), so it is a rewrite of the earlier answer with that target.
    Words other than previousAnswer.rewrite.formatOnly.words may number at most formatOnly.maxOtherWords."""
    from app.harness import answer_format

    fo = cfg(r).get("formatOnly") or {}
    if not fo or not answer_format.detect(text, r):
        return False
    toks = re.findall(r"[^\W\d_]+", text.casefold())
    if not toks or len(toks) > int(fo.get("maxWords", 12)):
        return False
    known = {str(w).casefold() for w in fo.get("words") or []}
    return sum(1 for t in toks if t not in known) <= int(fo.get("maxOtherWords", 0))


def size(text: str) -> int:
    """Characters of the answer without citations and Markdown marks: what the reader reads."""
    t = _CITE_RUN.sub("", text)
    t = re.sub(r"[*_#`>]", "", t)
    return len(" ".join(t.split()))


def words(text: str) -> int:
    return len(_CITE_RUN.sub("", text).split())


def cites(text: str) -> list[int]:
    return sorted({int(n) for n in _CITE.findall(text)})


def plan(message: str, earlier: str | None, r: Rules) -> tuple[str, dict[str, Any]] | None:
    """(the question for the model, context.rewrite), or None when the message is not a checked rewrite."""
    c = cfg(r)
    k = kind(message, r)
    if not k or not earlier or not earlier.strip() or not c.get("question"):
        return None
    ratio = float((c.get("maxRatio") or {}).get(k, 1.0))
    n_words = words(earlier)
    task = str((c.get("tasks") or {}).get(k) or "")
    task = task.replace("{words}", str(max(1, int(n_words * ratio)))).replace("{earlier}", str(n_words))
    q = str(c["question"]).replace("{task}", task).replace("{answer}", earlier.strip())
    return q, {
        "kind": k,
        "earlierChars": size(earlier),
        "earlierWords": n_words,
        "cites": cites(earlier),
        "cited": cited_sentences(earlier),
    }


def cited_sentences(text: str) -> list[dict[str, Any]]:
    """The earlier answer's sentences that cite a source: their content words and [n] (for carry_citations)."""
    from app.harness.sentences import CITATION, content_words, plain, split_spans

    out = []
    for a, b in split_spans(text):
        s = text[a:b]
        ns = sorted({int(x) for m in CITATION.finditer(s) for x in re.findall(r"\d+", m.group(1))})
        w = sorted(x for x in content_words(plain(s)) if not x[0].isdigit())
        if ns and w:
            out.append({"words": w, "cites": ns})
    return out[:80]


def carry_citations(text: str, info: dict[str, Any], r: Rules) -> str:
    """A rewrite keeps each kept sentence's [n] (owner 2026-12-02: "make it shorter" of a grounded answer dropped [1]
    from 6 of 9 sentences and came out UNGROUNDED). A sentence of the rewrite without a citation whose content words
    are mostly (previousAnswer.rewrite.carryMinShare) in one cited sentence of the earlier answer gets that sentence's
    [n]. Code only; grounding then checks it like any other sentence."""
    from app.harness.sentences import CITATION, content_words, plain, split_spans

    earlier = info.get("cited") or []
    if not earlier:
        return text
    share = float(cfg(r).get("carryMinShare", 0.6))
    min_words = int(cfg(r).get("carryMinWords", 2))
    allowed = set(info.get("cites") or [])
    out = text
    for a, b in reversed(split_spans(text)):
        s = text[a:b]
        if CITATION.search(s):
            continue
        w = {x for x in content_words(plain(s)) if not x[0].isdigit()}
        if len(w) < min_words:
            continue
        best, best_share = None, 0.0
        for e in earlier:
            got = len(w & set(e["words"])) / len(w)
            if got > best_share:
                best, best_share = e, got
        if not best or best_share < share:
            continue
        ns = [n for n in best["cites"] if n in allowed] or best["cites"]
        tag = "".join(f"[{n}]" for n in ns)
        core = s.rstrip()
        end = len(core)
        while end and core[end - 1] in ".!?។៕:;)\"'”’*_":
            end -= 1
        new = core[:end].rstrip() + " " + tag + core[end:] + s[len(core) :]
        out = out[:a] + new + out[b:]
    return out


def problems(text: str, info: dict[str, Any], r: Rules) -> tuple[list[str], str | None]:
    """(errors, the repair line) for a rewrite that breaks its rule; ([], None) when it is fine."""
    c = cfg(r)
    rep = c.get("repair") or {}
    errs, lines = [], []
    ratio = float((c.get("maxRatio") or {}).get(info["kind"], 1.0))
    limit = int(info["earlierChars"] * ratio)
    if size(text) > limit:
        errs.append(f"$: a {info['kind'].lower()} rewrite has {size(text)} characters, at most {limit} allowed")
        lines.append(
            str(rep.get(info["kind"]) or "")
            .replace("{got}", str(words(text)))
            .replace("{max}", str(max(1, int(info["earlierWords"] * ratio))))
            .replace("{earlier}", str(info["earlierWords"]))
        )
    bad = [n for n in cites(text) if n not in set(info.get("cites") or [])]
    if bad:
        errs.append(f"$: the rewrite cites {bad}, the earlier answer cited {info.get('cites') or []}")
        allowed = " ".join(f"[{n}]" for n in info.get("cites") or []) or str(rep.get("noCites") or "none")
        lines.append(
            str(rep.get("CITES") or "").replace("{cites}", allowed).replace("{bad}", " ".join(f"[{n}]" for n in bad))
        )
    return errs, (" ".join(x for x in lines if x) or None)


def fix(text: str, info: dict[str, Any], r: Rules) -> str:
    """The second miss, by code: citations the earlier answer did not have are removed, then whole sentences are cut
    from the end until it fits. The first sentence always stays."""
    allowed = set(info.get("cites") or [])
    text = _CITE_RUN.sub(lambda m: m.group(0) if int(m.group(1)) in allowed else "", text)
    ratio = float((cfg(r).get("maxRatio") or {}).get(info["kind"], 1.0))
    limit = int(info["earlierChars"] * ratio)
    if size(text) <= limit:
        return text.strip()
    pieces = re.split(r"((?<=[.!?។])\s+)", text.strip())  # sentences and the spaces / line breaks between them
    out = pieces[0]
    for i in range(1, len(pieces) - 1, 2):
        nxt = out + pieces[i] + pieces[i + 1]
        if size(nxt) > limit:
            break
        out = nxt
    return out.strip()
