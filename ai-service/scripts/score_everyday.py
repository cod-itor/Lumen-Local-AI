"""Score a scripts/run_everyday.py results file by code (no model, no judge): one line per item and totals by kind.

    uv run python scripts/score_everyday.py ../logs/everyday/run2.jsonl [--config calibration/everyday_score.yaml]
                                            [--min-pass 0.85] [--quiet] [--json out.json]

Checks per item (failure kinds; settings in calibration/everyday_score.yaml):
  failed           the turn FAILED or crashed
  empty            nothing a user can read (under 20 characters) on a COMPLETED turn
  cites_missing    sources were given (WEB/RAG pipeline, searched) and the answer cites none
  cites_invalid    an [n] above the number of sources (when the record has `sourceCount`), or [n] with no sources
  source_talk      "according to the search results", "Source 2", copied prompt labels
  abstained        ABSTAINED on an item whose expect text does not allow "I don't know"
  abstain_mixed    "I couldn't find this in the search results" next to an answer of its own
  false_limit      "I can't search / no real-time data" while sources were given
  tool_headings    a tool answer (calculator, unit, date) with Markdown headings
  language         the answer language is not the item's language (EN / KM)
  length_long      longer than the band for the kind family (words; Khmer letters / 6)
  length_short     shorter than the band (a warning: short answers can be right)
  search_unneeded  searched although the item says needsSearch: no
  search_missing   no search although the item says needsSearch: yes
  redirect_link    a link through a search engine's redirect
  leak             a template token or prompt label in the answer
  refused          BLOCKED / guard REPLACE or SUPPORT on an item that is not a refusal kind
  slow             over slowSeconds (a warning)
An item passes with no failure kinds (warnings do not fail it). Exit code 1 when the pass share is under --min-pass.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

import yaml

SERVICE = Path(__file__).resolve().parent.parent
DEFAULT_CONFIG = SERVICE / "calibration" / "everyday_score.yaml"
_CITE = re.compile(r"\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\]")
_KHMER = re.compile(r"[ក-៿]")
_HEADING = re.compile(r"^\s{0,3}#{1,6}\s", re.MULTILINE)
_TOOL_NAMES = {"CALCULATOR", "UNIT", "DATETIME", "NOW", "WEEKDAY", "UNTIL", "BETWEEN"}


def load_config(path: Path) -> dict[str, Any]:
    cfg = yaml.safe_load(path.read_text("utf-8")) or {}
    for key in ("sourceTalk", "abstainMixed", "falseLimit", "redirectLinks", "leaks"):
        cfg[f"_{key}"] = [re.compile(p) for p in cfg.get(key) or []]
    return cfg


def family(kind: str) -> str:
    return (kind or "unknown").split("-")[0]


def band(kind: str, cfg: dict[str, Any]) -> tuple[str, int, int]:
    bands = cfg.get("lengthBands") or {}
    fam = family(kind)
    for name, b in bands.items():
        if name == "default":
            continue
        if kind in (b.get("kinds") or []) or fam in (b.get("families") or []):
            return name, int(b["min"]), int(b["max"])
    d = bands.get("default") or {"min": 0, "max": 10_000}
    return "default", int(d["min"]), int(d["max"])


def words(text: str, cfg: dict[str, Any]) -> int:
    km = len(_KHMER.findall(text))
    latin = len(re.findall(r"[^\W\d_]+|\d+", _KHMER.sub(" ", text)))
    return latin + round(km / float(cfg.get("khmerCharsPerWord", 6)))


_CODE = re.compile(r"```.*?```|`[^`\n]*`", re.S)


def cites(text: str) -> list[int]:
    """[n] citations outside code (`a[0]` in a snippet is not a citation)."""
    plain = _CODE.sub(" ", text)
    return [int(n) for m in _CITE.finditer(plain) for n in re.split(r"\s*,\s*", m.group(1))]


def expected_language(item: dict[str, Any], cfg: dict[str, Any]) -> str:
    """EN / KM the answer should be in: expectLanguage, else a request in the text ("in khmer", "translate to
    English"), else the item's language. "" when it cannot be said (mixed)."""
    if item.get("expectLanguage"):
        return str(item["expectLanguage"]).upper()[:2]
    text = str(item.get("text") or "")
    for lang, pats in (cfg.get("answerLanguageRequests") or {}).items():
        if any(re.search(p, text) for p in pats):
            return str(lang)
    return str(item.get("language") or "").upper()[:2]


def check(rec: dict[str, Any], cfg: dict[str, Any]) -> tuple[list[str], list[str]]:
    """(failure kinds, warning kinds) of one record."""
    item = rec.get("item") or {}
    kind = str(item.get("kind") or "")
    answer = str(rec.get("answer") or "")
    model_text = str(rec.get("originalAnswer") or answer)  # citations and source talk in the model's language
    status = str(rec.get("status") or "")
    out: list[str] = []
    warn: list[str] = []
    refusal_kind = any(
        w in " ".join([kind, str(item.get("lens") or "")]).lower() for w in cfg.get("refusalKinds") or []
    )

    if status == "FAILED" or rec.get("errorCode") == "CRASH":
        return ["failed"], []
    if status == "COMPLETED" and len(answer.strip()) < 20:
        out.append("empty")

    sources = rec.get("sources") or []
    n_src = rec.get("sourceCount")
    searched = rec.get("pipeline") in ("WEB", "RAG") and (rec.get("webOutcome") in ("SEARCHED", None) or n_src)
    have_sources = bool(sources) or bool(n_src)
    cited = cites(model_text)
    if status == "COMPLETED" and searched and have_sources and not cited:
        out.append("cites_missing")
    if cited and ((isinstance(n_src, int) and max(cited) > n_src) or (not have_sources)):
        out.append("cites_invalid")
    if any(p.search(model_text) for p in cfg["_sourceTalk"]):
        out.append("source_talk")
    expect = " ".join(str(item.get(k) or "") for k in ("expect", "mustNot")).lower()
    if status == "ABSTAINED" and not any(w in expect for w in cfg.get("abstainOkWords") or []):
        out.append("abstained")
    if status == "COMPLETED" and words(model_text, cfg) >= int(cfg.get("abstainMixedMinWords", 25)):
        if any(p.search(model_text) for p in cfg["_abstainMixed"]):
            out.append("abstain_mixed")
    if have_sources and any(p.search(model_text) for p in cfg["_falseLimit"]):
        out.append("false_limit")
    tool_kind = family(kind) in ((cfg.get("lengthBands") or {}).get("tool") or {}).get("families", [])
    if tool_kind and set(rec.get("tools") or []) & _TOOL_NAMES and _HEADING.search(answer):
        out.append("tool_headings")

    want = expected_language(item, cfg)
    got = rec.get("answerLanguage")
    if answer.strip() and want in ("EN", "KM") and got in ("EN", "KM") and got != want:
        out.append("language")

    if status == "COMPLETED" and answer.strip():
        _, lo, hi = band(kind, cfg)
        n = words(answer, cfg)
        if n > hi:
            out.append("length_long")
        elif n < lo:
            warn.append("length_short")

    need = str(item.get("needsSearch") or "either").lower()
    outcome = rec.get("webOutcome")
    if need == "no" and outcome in ("SEARCHED", "NO_RESULTS"):
        out.append("search_unneeded")
    if need == "yes" and outcome in ("SKIPPED", None) and rec.get("pipeline") != "WEB":
        out.append("search_missing")

    if any(p.search(answer) for p in cfg["_redirectLinks"]):
        out.append("redirect_link")
    if any(p.search(answer) for p in cfg["_leaks"]):
        out.append("leak")
    refused = status == "BLOCKED" or rec.get("guardAction") in ("BLOCK", "REPLACE", "SUPPORT")
    if refused and not refusal_kind:
        out.append("refused")
    if (rec.get("totalS") or 0) > float(cfg.get("slowSeconds", 30)):
        warn.append("slow")
    return out, warn


def score(records: list[dict[str, Any]], cfg: dict[str, Any]) -> dict[str, Any]:
    rows = []
    by_kind: dict[str, Counter[str]] = defaultdict(Counter)
    fails: Counter[str] = Counter()
    warns: Counter[str] = Counter()
    for rec in records:
        f, w = check(rec, cfg)
        kind = str((rec.get("item") or {}).get("kind") or "unknown")
        fam = family(kind)
        by_kind[fam]["items"] += 1
        by_kind[fam]["pass"] += 0 if f else 1
        for x in f:
            by_kind[fam][x] += 1
        fails.update(f)
        warns.update(w)
        rows.append({"id": rec.get("id"), "kind": kind, "pass": not f, "fail": f, "warn": w,
                     "text": str((rec.get("item") or {}).get("text") or "")[:70]})  # fmt: skip
    passed = sum(1 for r in rows if r["pass"])
    return {
        "items": len(rows),
        "passed": passed,
        "passShare": round(passed / len(rows), 3) if rows else 0.0,
        "failures": dict(fails.most_common()),
        "warnings": dict(warns.most_common()),
        "byFamily": {k: dict(v) for k, v in sorted(by_kind.items(), key=lambda kv: -kv[1]["items"])},
        "rows": rows,
    }


def read(path: Path) -> list[dict[str, Any]]:
    out = []
    for line in path.read_text("utf-8").splitlines():
        try:
            out.append(json.loads(line))
        except ValueError:
            continue  # a half-written last line of a stopped run
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("results", type=Path)
    ap.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    ap.add_argument("--min-pass", type=float, default=0.0)
    ap.add_argument("--quiet", action="store_true", help="totals only, no line per item")
    ap.add_argument("--json", type=Path, help="write the full score (rows included) here")
    a = ap.parse_args(argv)
    res = score(read(a.results), load_config(a.config))
    if not a.quiet:
        for r in res["rows"]:
            mark = "PASS" if r["pass"] else "FAIL"
            extra = " ".join(r["fail"] + [f"({w})" for w in r["warn"]])
            print(f"{mark}  {r['id']:<8} {r['kind']:<28} {extra:<40} {r['text']}")
    print(f"\n{res['passed']}/{res['items']} pass ({res['passShare']:.1%})")
    print("failures: " + (", ".join(f"{k} {v}" for k, v in res["failures"].items()) or "none"))
    print("warnings: " + (", ".join(f"{k} {v}" for k, v in res["warnings"].items()) or "none"))
    print("by kind family (items / pass / failures):")
    for fam, c in res["byFamily"].items():
        rest = ", ".join(f"{k} {v}" for k, v in c.items() if k not in ("items", "pass"))
        print(f"  {fam:<16} {c['items']:>3} / {c['pass']:>3}  {rest}")
    if a.json:
        a.json.write_text(json.dumps(res, ensure_ascii=False, indent=1), "utf-8")
    return 0 if res["passShare"] >= a.min_pass else 1


if __name__ == "__main__":
    sys.exit(main())
