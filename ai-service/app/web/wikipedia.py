"""Wikipedia asked directly, a dependable second source for what / who / define questions
(rules/harness.yaml → web.wikipedia; HARNESS.md §7.4 step 2).

One request per lookup to the public MediaWiki Action API (no key, no account): the best-matching article's title,
address and plain text, through the URL safety validator. Wikimedia's API etiquette is kept: a User-Agent that names
the client (`userAgent`, with no personal or project detail), one request at a time, `maxlag`, and a refusal or
Retry-After backs off the source (app.web.engines). The article is used as a real page (no second request); the
source link names the article, as the CC BY-SA licence asks.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any
from urllib.parse import urlencode

from app.rules.models import Rules
from app.web import engines

log = logging.getLogger(__name__)

NAME = "wikipedia"
_lock: dict[int, asyncio.Lock] = {}  # one request at a time (one lock per event loop: tests run several)
_TAGS = re.compile(r"<[^>]+>")


def cfg(r: Rules) -> dict[str, Any]:
    return (r.harness.get("web") or {}).get("wikipedia") or {}


def allowed(intents: list[str], r: Rules) -> bool:
    """Wikipedia is on and the question is not about something current (CURRENT_INFO): "what is the weather today"
    must not bring the article "Weather"."""
    c = cfg(r)
    return bool(c.get("enabled", True)) and not set(intents) & set(c.get("skipIntents") or [])


def wanted(text: str, intents: list[str], r: Rules) -> bool:
    """A what / who / define question (web.wikipedia.patterns), or any Khmer question (khmerAnyQuestion), when
    `allowed`."""
    c = cfg(r)
    if not allowed(intents, r):
        return False
    if c.get("khmerAnyQuestion") and engines.language(text) == "KM":
        return True  # a Khmer question asks km.wikipedia whatever its form ("when was … built" too)
    return any(p.search(text) for p in r.patterns.get("web.wikipedia.patterns", []))


def search_text(query: str, r: Rules) -> str:
    """The article search: the query without question phrases (web.wikipedia.queryStrip), spaces evened out."""
    for p in r.patterns.get("web.wikipedia.queryStrip", []):
        query = p.sub(" ", query)
    return " ".join(query.split())


def _retry_seconds(value: str | None) -> float | None:
    try:
        return float(value) if value is not None else None
    except ValueError:
        return None  # an HTTP date: our own back-off applies


async def lookup(query: str, r: Rules, info: list[dict[str, Any]] | None = None) -> list[dict[str, Any]]:
    """At most one search-result-shaped dict {title, url, content, text, engine}, `text` being the article. Never
    raises: a refusal, a lag, a timeout or no article give [] (and a line in `info`)."""
    from app.guard.url_safety import safe_get

    c = cfg(r)
    lang = engines.language(query)
    host = str((c.get("hosts") or {}).get(lang) or "en.wikipedia.org")
    row: dict[str, Any] = {"engine": NAME, "host": host}
    if info is not None:
        info.append(row)
    why = engines.why_not(NAME, r, total=False)
    if why:
        row["skipped"] = why
        return []
    params = {
        "action": "query",
        "format": "json",
        "formatversion": "2",
        "generator": "search",
        "gsrsearch": search_text(query, r) or query,
        "gsrlimit": "1",
        "gsrnamespace": "0",
        "prop": "extracts|info|pageprops",
        "inprop": "url",
        "ppprop": "disambiguation",
        "explaintext": "1",
        "exsectionformat": "plain",
        "redirects": "1",
        "maxlag": str(int(c.get("maxlag") or 5)),
    }
    url = f"https://{host}/w/api.php?{urlencode(params)}"
    lock = _lock.setdefault(id(asyncio.get_running_loop()), asyncio.Lock())
    async with lock:
        engines.note_sent(NAME, total=False)
        try:
            page = await safe_get(
                url,
                headers={"User-Agent": str(c.get("userAgent") or "Lumen/1.0"), "Accept": "application/json"},
                max_bytes=int(c.get("maxBytes") or 3_000_000),
                time_limit=float(c.get("timeoutSeconds") or 6),
                max_redirects=1,
            )
        except Exception as e:  # noqa: BLE001 — blocked, timed out or unreachable: the source is just missing
            row["error"] = getattr(e, "reason", None) or type(e).__name__
            return []
    if page.status in (403, 429, 503):
        wait = engines.note_refused(NAME, r, _retry_seconds(page.retry_after))
        row.update(error=f"HTTP {page.status}", backoffSeconds=round(wait))
        if page.status == 403:
            log.warning("Wikipedia refused the request (HTTP 403); the source is unavailable for %d s", wait)
        return []
    if page.status != 200:
        row["error"] = f"HTTP {page.status}"
        return []
    try:
        data = json.loads(page.body.decode(page.charset or "utf-8", errors="replace"))
    except ValueError:
        row["error"] = "BAD_JSON"
        return []
    err = data.get("error") if isinstance(data, dict) else None
    if isinstance(err, dict):
        if err.get("code") == "maxlag":  # the servers are lagging: wait as asked
            wait = engines.note_refused(NAME, r, _retry_seconds(page.retry_after) or 5.0)
            row.update(error="maxlag", backoffSeconds=round(wait))
        else:
            row["error"] = str(err.get("code") or "API_ERROR")
        return []
    engines.note_ok(NAME)
    pages = ((data.get("query") or {}).get("pages") or []) if isinstance(data, dict) else []
    out = []
    for p in pages if isinstance(pages, list) else []:
        if not isinstance(p, dict) or (p.get("pageprops") or {}).get("disambiguation") is not None:
            continue
        text = _TAGS.sub("", str(p.get("extract") or "")).strip()[: int(c.get("maxChars") or 20000)]
        link = str(p.get("fullurl") or "")
        if len(text) < int(c.get("minChars") or 200) or not link.startswith("https://"):
            continue
        title = str(p.get("title") or "")
        out.append({"title": title, "url": link, "content": text[:600], "text": text, "engine": NAME})
    row["results"] = len(out)
    return out
