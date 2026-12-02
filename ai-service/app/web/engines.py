"""Which search engine answers a query (rules/harness.yaml → web.engines; HARNESS.md §7.4 step 2).

One engine per query, in turn, from the list for the query's script (Khmer or not); a second engine only when the first
fails or finds little. Every request counts against a per-engine limit (per minute, per hour) and an overall limit,
shared by all users of this AI service. An engine that refuses (HTTP 429, CAPTCHA, access denied, suspended) is left
alone by us for `backoffMinutes.first`, doubling up to `backoffMinutes.max` while it keeps refusing; one answer resets
it. A burst therefore spreads over the engines and never hammers one that already said no.
"""

from __future__ import annotations

import re
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Any

from app.rules.models import Rules

_KHMER = re.compile(r"[ក-៿᧠-᧿]")


def _clock() -> float:  # tests replace it
    return time.monotonic()


@dataclass
class _Engine:
    sent: deque[float] = field(default_factory=deque)  # request times of the last hour
    until: float = 0.0  # backed off until this time
    refusals: int = 0  # refusals in a row


_state: dict[str, _Engine] = {}
_total: deque[float] = deque()  # SearXNG requests of the last minute, every engine
_turn: dict[str, int] = {}  # next engine in turn, per language


def reset() -> None:
    """Forget every count and back-off (tests)."""
    _state.clear()
    _total.clear()
    _turn.clear()


def cfg(r: Rules) -> dict[str, Any]:
    return (r.harness.get("web") or {}).get("engines") or {}


def language(query: str) -> str:
    return "KM" if _KHMER.search(query) else "EN"


def _engine(name: str) -> _Engine:
    return _state.setdefault(name, _Engine())


def _prune(dq: deque[float], now: float, window: float) -> None:
    while dq and now - dq[0] >= window:
        dq.popleft()


def _limit(c: dict[str, Any], key: str, name: str) -> int | None:
    lim = c.get(key) or {}
    v = lim.get(name, lim.get("default"))
    return None if v is None else int(v)


def why_not(name: str, r: Rules, *, total: bool = True) -> str | None:
    """None when `name` may be asked now; else BACKED_OFF, RATE_LIMITED or TOTAL_LIMITED."""
    c, now, e = cfg(r), _clock(), _engine(name)
    if now < e.until:
        return "BACKED_OFF"
    _prune(e.sent, now, 3600)
    per_min, per_hour = _limit(c, "perMinute", name), _limit(c, "perHour", name)
    if per_min is not None and sum(1 for t in e.sent if now - t < 60) >= per_min:
        return "RATE_LIMITED"
    if per_hour is not None and len(e.sent) >= per_hour:
        return "RATE_LIMITED"
    if total:
        _prune(_total, now, 60)
        cap = c.get("totalPerMinute")
        if cap is not None and len(_total) >= int(cap):
            return "TOTAL_LIMITED"
    return None


def pick(
    lang: str, r: Rules, exclude: set[str] | frozenset[str] = frozenset(), *, current: bool = False
) -> tuple[str | None, dict[str, str]]:
    """(the engine to ask, why each engine before it was passed over). The first pick of a query moves the turn on,
    so the next query starts at the following engine; a second pick (`exclude` = the engines already asked) does
    not. `current` (a question about something recent) uses web.engines.orderCurrent: engines that date their
    results and can keep recent pages only."""
    table = (cfg(r).get("orderCurrent") if current else None) or cfg(r).get("order") or {}
    order = [str(x) for x in table.get(lang) or table.get("EN") or []]
    if not order:
        return None, {}
    turn_key = f"{lang}:current" if current and cfg(r).get("orderCurrent") else lang
    start = _turn.get(turn_key, 0) % len(order)
    skipped: dict[str, str] = {}
    for k in range(len(order)):
        name = order[(start + k) % len(order)]
        if name in exclude:
            continue
        why = why_not(name, r)
        if why:
            skipped[name] = why
            if why == "TOTAL_LIMITED":
                break  # no engine may be asked now
            continue
        if not exclude:
            _turn[turn_key] = (start + k + 1) % len(order)
        return name, skipped
    return None, skipped


def note_sent(name: str, *, total: bool = True) -> None:
    now = _clock()
    _engine(name).sent.append(now)
    if total:
        _total.append(now)


def note_ok(name: str) -> None:
    e = _engine(name)
    e.refusals, e.until = 0, 0.0


def note_refused(name: str, r: Rules, retry_after: float | None = None) -> float:
    """Back off from `name`; returns the seconds we now wait. A Retry-After longer than our own wait wins."""
    b = cfg(r).get("backoffMinutes") or {}
    first, most = float(b.get("first") or 15), float(b.get("max") or 120)
    e = _engine(name)
    e.refusals += 1
    wait = min(first * 2 ** (e.refusals - 1), most) * 60
    if retry_after and retry_after > wait:
        wait = retry_after
    e.until = max(e.until, _clock() + wait)
    return wait


def is_refusal(errors: list[str], r: Rules) -> bool:
    """The engine said no (rate limit, CAPTCHA, access denied, suspended), as opposed to being slow or unreachable."""
    words = [str(x).casefold() for x in cfg(r).get("refusalErrors") or []]
    return any(w in str(e).casefold() for e in errors for w in words)


def snapshot() -> dict[str, dict[str, Any]]:
    """Each engine's requests in the last minute / hour and how long it is still backed off (status, tests)."""
    now = _clock()
    out = {}
    for name, e in _state.items():
        _prune(e.sent, now, 3600)
        out[name] = {
            "lastMinute": sum(1 for t in e.sent if now - t < 60),
            "lastHour": len(e.sent),
            "backedOffSeconds": max(0, round(e.until - now)),
            "refusals": e.refusals,
        }
    return out
