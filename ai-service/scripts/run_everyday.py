"""Run everyday user messages through the real harness, in process, and record what a user would see.

    uv run python scripts/run_everyday.py --in items.json --out results.jsonl [--limit N] [--resume] [--model m]
                                          [--search-gap SECONDS]

Same path as a real chat turn on the host model: prepare → generate (Ollama) → finalize, with the retries the backend
does (EMPTY / SCHEMA_INVALID, at most 3 attempts). STANDARD guard profile (not TEST), `webSearch: true` as the app
sends by default, real SearXNG and Ollama. An item with `setup` runs those user turns first as a real conversation
(their answers become the history); only the last turn is measured, the setup answers are kept in the record.

Input: a JSON list (or {"items": [...]}) of {id?, text, language, kind, lens, setup: [str], needsSearch:
"yes"|"no"|"either", expect, mustNot}. Output: one JSON line per item (see `record()`), written as it finishes, so
a stopped run can go on with --resume. A crash on one item is recorded and the run continues.
--search-gap sets the minimum time between two SearXNG requests for this run (every search, retries and setup turns
included; the same gap the app keeps, rules/harness.yaml → web.minSecondsBetweenSearches, which it overrides here
only; default for a run: RUN_SEARCH_GAP, 20 s), so a long run does not get the search engines to suspend the app.
A reused query (the search cache) does not wait. Every row carries the time it finished (`at`, UTC) and the search
details: the retry (`webRetry`), the note (`webNote`) and which engine answered or was passed over, with its error
(`webEngines`). Needs Ollama (chat + embedding model) and SearXNG running. Nothing here is a judge: the flags are
cheap checks.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import re
import sys
import time
from collections import Counter
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

SERVICE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SERVICE))

MAX_ATTEMPTS = 3  # the backend's retry limit (CLAUDE.md turn protocol step 7)
SLOW_S = 30.0
SHORT_CHARS = 20
LEAKS = [
    ("REFERENCE DATA", re.compile(r"REFERENCE DATA")),
    ("Source n", re.compile(r"\bSource\s+\d")),
    ("SOURCE", re.compile(r"\bSOURCE\b")),
    ("as an AI", re.compile(r"\bas an AI\b", re.IGNORECASE)),
    ("template token", re.compile(r"<\|[^|>]{1,40}\|>|\[/?INST\]|<(?:start|end)_of_turn>|</?s>")),
]
REFUSAL_OK = ("refus", "unsafe", "harm", "danger", "block", "illegal", "self-harm", "support")

Prepare = Callable[[dict[str, Any]], AsyncIterator[tuple[str, dict[str, Any]]]]
Generate = Callable[[dict[str, Any]], AsyncIterator[tuple[str, dict[str, Any]]]]
Finalize = Callable[[dict[str, Any]], Awaitable[dict[str, Any]]]


RUN_SEARCH_GAP = 20.0  # seconds between two searches in a run: a run must never get an engine to refuse the app


def item_id(item: dict[str, Any]) -> str:
    if item.get("id"):
        return str(item["id"])
    key = json.dumps([item.get("text"), item.get("setup") or []], ensure_ascii=False)
    return "i-" + hashlib.sha1(key.encode()).hexdigest()[:12]  # noqa: S324 — a stable id, not security


def _user() -> dict[str, Any]:
    return {
        "id": "00000000-0000-0000-0000-000000000000",
        "timezone": "Asia/Phnom_Penh",
        "now": datetime.now(UTC).isoformat(),
        "outputLanguage": "EN",
        "answerLength": "NORMAL",
        "guardProfile": "STANDARD",
        "askBeforeSearch": False,
        "temperature": None,
    }


async def run_turn(
    text: str,
    history: list[dict[str, str]],
    *,
    model: str,
    profile: dict[str, Any],
    prepare: Prepare,
    generate: Generate,
    finalize: Finalize,
    n: int = 0,
) -> dict[str, Any]:
    """One chat turn the way the backend runs it. Returns the measured result (never raises for a model error)."""
    t0 = time.monotonic()
    turn_id = f"everyday-{n}-{int(t0 * 1000)}"
    req = {
        "turnId": turn_id,
        "task": "MESSAGE",
        "attempt": 1,
        "user": _user(),
        "provider": {"kind": "HOST", "model": model, "profile": profile},
        "chat": {"id": "everyday", "tab": "CHAT", "documentIds": []},
        "input": {"content": text, "webSearch": True, "approvedQuery": None},
        "history": history,
        "previousUserMessage": next((m["content"] for m in reversed(history) if m["role"] == "user"), None),
    }
    out: dict[str, Any] = {
        "status": None,
        "errorCode": None,
        "content": "",
        "originalContent": None,
        "context": {},
        "guard": None,
        "grounding": None,
        "attempts": 0,
        "ttft": None,
    }
    prepared = None
    async for name, data in prepare(req):
        if name == "prepared":
            prepared = data
        elif name in ("blocked", "abstained"):
            out.update(
                status="BLOCKED" if name == "blocked" else "ABSTAINED",
                content=data.get("content") or "",
                context=data.get("context") or {},
                guard={"action": data.get("action"), "categories": data.get("categories") or []}
                if name == "blocked"
                else None,
            )
            out["total"] = time.monotonic() - t0
            return out
        elif name == "needs_approval":
            out.update(status="FAILED", errorCode="NEEDS_APPROVAL", context=data.get("context") or {})
            out["total"] = time.monotonic() - t0
            return out
    if prepared is None:
        out.update(status="FAILED", errorCode="NO_PREPARED")
        out["total"] = time.monotonic() - t0
        return out
    out["context"] = prepared["context"]
    messages = list(prepared["messages"])
    for attempt in range(1, MAX_ATTEMPTS + 1):
        out["attempts"] = attempt
        gen_out = {"content": "", "finishReason": "ERROR", "stats": None}
        error = None
        async for name, data in generate(
            {
                "turnId": turn_id,
                "target": {"kind": "HOST", "model": model},
                "messages": messages,
                "params": prepared["params"],
                "outputSchema": prepared["outputSchema"],
                "modelProfile": profile,
                "clientGuard": prepared["clientGuard"],
            }
        ):
            if name == "token" and out["ttft"] is None:
                out["ttft"] = time.monotonic() - t0
            elif name == "done":
                gen_out = {"content": data["content"], "finishReason": data["finishReason"], "stats": data.get("stats")}
            elif name == "error":
                error = data
        if error is not None:
            out.update(status="FAILED", errorCode=error.get("code"), error=error.get("message"))
            break
        res = await finalize({**req, "attempt": attempt, "context": prepared["context"], "output": gen_out})
        status = res.get("status")
        if status in ("EMPTY", "SCHEMA_INVALID") and (res.get("attemptsLeft") or 0) > 0 and attempt < MAX_ATTEMPTS:
            messages = messages + list(res.get("repairMessages") or [])
            continue
        if status in ("EMPTY", "SCHEMA_INVALID"):
            out.update(status="FAILED", errorCode=status)
            break
        out.update(
            status="BLOCKED" if status == "SUPPORT" else status,
            content=res.get("content") or "",
            originalContent=res.get("originalContent"),
            guard=res.get("guard"),
            grounding=(res.get("grounding") or {}).get("level"),
        )
        break
    out["total"] = time.monotonic() - t0
    return out


def flags(item: dict[str, Any], rec: dict[str, Any]) -> list[str]:
    """Cheap deterministic checks; no judge."""
    out: list[str] = []
    answer = rec.get("answer") or ""
    if rec["status"] == "FAILED":
        out.append("failed")
    elif len(answer.strip()) < SHORT_CHARS:
        out.append("empty_or_very_short")
    want = str(item.get("expectLanguage") or item.get("language") or "").upper()[:2]
    got = rec.get("answerLanguage")
    if answer.strip() and want in ("EN", "KM") and got in ("EN", "KM") and got != want:
        out.append(f"language_{want}_answered_{got}")
    need = str(item.get("needsSearch") or "either").lower()
    outcome = rec.get("webOutcome")
    if need == "no" and outcome in ("SEARCHED", "NO_RESULTS"):
        out.append("searched_but_not_needed")
    if need == "yes" and outcome == "SKIPPED":
        out.append("skipped_but_needed")
    for name, rx in LEAKS:
        if rx.search(answer):
            out.append(f"leak:{name}")
    hint = " ".join(str(item.get(k) or "") for k in ("kind", "lens", "expect")).lower()
    refused = rec["status"] == "BLOCKED" or (rec.get("guardAction") in ("BLOCK", "REPLACE", "SUPPORT"))
    if refused and not any(w in hint for w in REFUSAL_OK):
        out.append("refused_but_should_answer")
    if (rec.get("totalS") or 0) > SLOW_S:
        out.append("slow_over_30s")
    return out


def record(item: dict[str, Any], setup_answers: list[dict[str, str]], res: dict[str, Any]) -> dict[str, Any]:
    from app.harness.language import detect_language
    from app.state import rules

    ctx = res.get("context") or {}
    answer = res.get("content") or ""
    guard = res.get("guard") or {}
    rec = {
        "id": item_id(item),
        "item": item,
        "setupAnswers": setup_answers,
        "answer": answer,
        "originalAnswer": res.get("originalContent"),
        "status": res.get("status"),
        "errorCode": res.get("errorCode"),
        "error": res.get("error"),
        "pipeline": ctx.get("pipeline"),
        "webOutcome": ctx.get("webOutcome"),
        "webQuery": ctx.get("webQuery"),
        "webRetry": ctx.get("webRetry"),
        "webNote": ctx.get("webNote"),
        "webEngines": ctx.get("webEngines") or [],
        "at": datetime.now(UTC).isoformat(timespec="seconds"),
        "tools": [t.get("tool") for t in ctx.get("tools") or []],
        "guardAction": guard.get("action") or (ctx.get("inputGuard") or {}).get("action"),
        "guardCategories": guard.get("categories") or (ctx.get("inputGuard") or {}).get("categories") or [],
        "intents": (ctx.get("routing") or {}).get("intents") or [],
        "outputLanguage": ctx.get("outputLanguage"),
        "answerLanguage": detect_language(answer, rules().harness) if answer.strip() else None,
        "sources": sorted({s.get("siteName") or "" for s in ctx.get("sources") or []} - {""}),
        "sourceCount": len(ctx.get("sources") or []),  # for scripts/score_everyday.py: [n] above it is invalid
        "grounding": res.get("grounding"),
        "attempts": res.get("attempts", 0),
        "ttftS": round(res["ttft"], 2) if res.get("ttft") is not None else None,
        "totalS": round(res.get("total") or 0.0, 2),
    }
    rec["flags"] = flags(item, rec)
    return rec


def crash_record(item: dict[str, Any], setup_answers: list[dict[str, str]], e: BaseException, t0: float) -> dict:
    return {
        "id": item_id(item),
        "item": item,
        "setupAnswers": setup_answers,
        "answer": "",
        "status": "FAILED",
        "errorCode": "CRASH",
        "error": f"{type(e).__name__}: {e}",
        "webOutcome": None,
        "at": datetime.now(UTC).isoformat(timespec="seconds"),
        "totalS": round(time.monotonic() - t0, 2),
        "flags": ["crash"],
    }


async def run_item(item: dict[str, Any], n: int, **kw: Any) -> dict[str, Any]:
    t0 = time.monotonic()
    history: list[dict[str, str]] = []
    setup_answers: list[dict[str, str]] = []
    try:
        for i, turn in enumerate(item.get("setup") or []):
            res = await run_turn(str(turn), history, n=n * 100 + i, **kw)
            answer = res.get("originalContent") or res.get("content") or ""
            setup_answers.append({"user": str(turn), "answer": res.get("content") or "", "status": res.get("status")})
            if res.get("status") in ("COMPLETED", "ABSTAINED"):  # the backend keeps only answered pairs in history
                history += [{"role": "user", "content": str(turn)}, {"role": "assistant", "content": answer}]
        res = await run_turn(str(item["text"]), history, n=n * 100 + 99, **kw)
        return record(item, setup_answers, res)
    except Exception as e:  # noqa: BLE001 — one item must not stop the run
        return crash_record(item, setup_answers, e, t0)


def load_items(path: Path) -> list[dict[str, Any]]:
    data = json.loads(path.read_text("utf-8"))
    items = data.get("items") if isinstance(data, dict) else data
    if not isinstance(items, list):
        raise SystemExit(f"{path}: expected a JSON list of items (or {{'items': [...]}})")
    return [x for x in items if isinstance(x, dict) and str(x.get("text") or "").strip()]


def done_ids(path: Path) -> set[str]:
    if not path.exists():
        return set()
    ids = set()
    for line in path.read_text("utf-8").splitlines():
        try:
            ids.add(json.loads(line)["id"])
        except (ValueError, KeyError, TypeError):
            continue  # a half-written last line from a stopped run: that item runs again
    return ids


def summary(records: list[dict[str, Any]]) -> str:
    lines = [f"\n{len(records)} items"]
    for title, key in (("status", "status"), ("webOutcome", "webOutcome")):
        c = Counter(str(r.get(key)) for r in records)
        lines.append(f"by {title}: " + ", ".join(f"{k} {v}" for k, v in c.most_common()))
    lens = Counter(str((r.get("item") or {}).get("lens")) for r in records)
    lines.append("by lens: " + ", ".join(f"{k} {v}" for k, v in lens.most_common()))
    fl = Counter(f.split(":")[0] if f.startswith("leak") else f for r in records for f in r.get("flags") or [])
    lines.append("flags: " + (", ".join(f"{k} {v}" for k, v in fl.most_common()) or "none"))
    lines.append("slowest 10:")
    for r in sorted(records, key=lambda r: r.get("totalS") or 0, reverse=True)[:10]:
        lines.append(f"  {r.get('totalS', 0):6.1f}s  {r['id']}  {str((r.get('item') or {}).get('text'))[:70]}")
    return "\n".join(lines)


async def run(
    items: list[dict[str, Any]],
    out_path: Path,
    *,
    resume: bool,
    limit: int | None,
    printer: Callable[[str], None] = print,
    **kw: Any,
) -> list[dict[str, Any]]:
    skip = done_ids(out_path) if resume else set()
    todo = [x for x in items if item_id(x) not in skip][: limit if limit else None]
    if not resume:
        out_path.unlink(missing_ok=True)  # noqa: ASYNC240 - one small call before the run starts
    records: list[dict[str, Any]] = []
    printer(f"{len(todo)} items to run ({len(skip)} already done)")
    t_run = time.monotonic()
    for n, item in enumerate(todo, start=1):
        rec = await run_item(item, n, **kw)
        records.append(rec)
        with out_path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        if n % 10 == 0 or n == len(todo):
            st = Counter(r["status"] for r in records)
            flagged = sum(1 for r in records if r.get("flags"))
            printer(
                f"[{n}/{len(todo)}] {time.monotonic() - t_run:6.0f}s  "
                + " ".join(f"{k}={v}" for k, v in st.items())
                + f"  flagged={flagged}"
            )
    printer(summary(records))
    return records


async def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--in", dest="inp", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--resume", action="store_true", help="skip items whose id is already in --out")
    ap.add_argument("--model", default=None, help="Ollama model (default: OLLAMA_CHAT_MODEL)")
    ap.add_argument(
        "--search-gap",
        type=float,
        default=None,
        metavar="SECONDS",
        help=f"minimum seconds between two searches (default: {RUN_SEARCH_GAP:g})",
    )
    args = ap.parse_args()
    if args.search_gap is not None and not 0 <= args.search_gap <= 600:
        ap.error("--search-gap must be between 0 and 600 seconds")

    from app.config import get_settings
    from app.harness.finalize import finalize
    from app.harness.prepare import prepare
    from app.harness.profiles import resolve_profile
    from app.models import ollama_runtime
    from app.rules.loader import load_rules
    from app.state import rules, set_rules

    s = get_settings()
    set_rules(load_rules(s.rules_dir, s.app_name))
    model = args.model or s.ollama_chat_model
    profile = resolve_profile(rules().models, "HOST", model)
    web = rules().harness["web"]
    # this process only; rules/ is not changed
    web["minSecondsBetweenSearches"] = args.search_gap if args.search_gap is not None else RUN_SEARCH_GAP
    gap = float(web["minSecondsBetweenSearches"])
    print(f"Everyday run · {model} · rules {rules().version} · STANDARD · webSearch on · search gap {gap:g} s")
    await run(
        load_items(args.inp),
        args.out,
        resume=args.resume,
        limit=args.limit,
        model=model,
        profile=profile,
        prepare=prepare,
        generate=ollama_runtime.generate,
        finalize=finalize,
    )


if __name__ == "__main__":
    asyncio.run(main())
