"""SearXNG JSON search (AI_SERVICE.md §7.5).

SearXNG is our own local service, so it is not URL-checked; its results are.
"""

from __future__ import annotations

from typing import Any
from urllib.parse import urlsplit, urlunsplit

import httpx

from app.config import get_settings
from app.errors import ServiceError

ENGINES_REFUSING = "ENGINES_REFUSING"


def _repair(url: str, engine: str) -> tuple[str, bool] | None:
    """(url, snippetOnly), or None to drop the result. Brave's results in this SearXNG version carry a link without a
    host ("http:///go/v1/…", Brave's own redirect page, which serves no content): it is pointed at search.brave.com
    and used as a title + snippet only, never fetched."""
    parts = urlsplit(url)
    if parts.hostname:
        return url, False
    if engine == "brave" and parts.path.startswith("/go/"):
        return urlunsplit(("https", "search.brave.com", parts.path, parts.query, "")), True
    return None


async def search(
    query: str,
    safesearch: int,
    limit: int,
    wait_seconds: float = 10.0,
    engines: list[str] | None = None,
    time_range: str | None = None,
) -> list[dict[str, Any]]:
    """Raises WEB_UNAVAILABLE when SearXNG does not answer properly, and WEB_UNAVAILABLE with
    `details.reason = ENGINES_REFUSING` when it answers with no result while engines report errors (suspended after a
    CAPTCHA or HTTP 429, timing out): the engines are refusing requests, which is not "nothing found".
    `engines` asks only those engines (no category is sent then: SearXNG would add every engine of it).
    `time_range` (day | week | month | year) keeps recent pages only; SearXNG skips an engine that cannot filter."""
    s = get_settings()
    params: dict[str, Any] = {"q": query, "format": "json", "language": "en", "safesearch": safesearch}
    if time_range:
        params["time_range"] = time_range
    if engines:
        params["engines"] = ",".join(engines)
    else:
        params["categories"] = "general"
    try:
        async with httpx.AsyncClient(timeout=wait_seconds) as client:
            r = await client.get(f"{s.searxng_url}/search", params=params)
            r.raise_for_status()
            data = r.json()
    except (httpx.HTTPError, ValueError) as e:
        raise ServiceError("WEB_UNAVAILABLE", "Web search is unavailable.", 503, {"retryable": True}) from e
    results = data.get("results") if isinstance(data, dict) else None
    if results is not None and not isinstance(results, list):
        results = None
    if results is None and not (isinstance(data, dict) and "results" not in data):
        # A body that is not {"results": [...]} (a list, null, a string): the service is not answering properly.
        raise ServiceError("WEB_UNAVAILABLE", "Web search is unavailable.", 503, {"retryable": True})
    unresponsive = data.get("unresponsive_engines") if isinstance(data, dict) else None
    if not results and isinstance(unresponsive, list) and unresponsive:
        rows = [u for u in unresponsive if isinstance(u, list | tuple) and u]
        names = sorted({str(u[0]) for u in rows})
        errors = sorted({str(u[1]) for u in rows if len(u) > 1})  # "timeout", "HTTP connection error", "Suspended: …"
        raise ServiceError(
            "WEB_UNAVAILABLE",
            "The search engines are temporarily refusing requests.",
            503,
            {"retryable": True, "reason": ENGINES_REFUSING, "engines": names, "errors": errors},
        )
    out = []
    for item in results or []:
        if not isinstance(item, dict):
            continue  # a result that is not an object is skipped
        fixed = _repair(str(item.get("url") or ""), str(item.get("engine") or ""))
        if fixed:
            out.append(
                {
                    "title": str(item.get("title") or ""),
                    "url": fixed[0],
                    "content": str(item.get("content") or ""),
                    "publishedDate": item.get("publishedDate"),
                    **({"snippetOnly": True, "engine": str(item.get("engine") or "")} if fixed[1] else {}),
                }
            )
        if len(out) >= limit * 2:
            break
    return out
