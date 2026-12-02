"""Search-engine redirect links → the real page (HARNESS.md §7.4 step 2).

A result link that points at an engine's own click-through page ("check this link before continuing") is never stored,
shown or fetched: it is unwrapped to the target when the target is written in the link, and the result is dropped when
it is not. Forms seen from the engines:

- Brave (through SearXNG): `http:///go/v1/<token>`, later stored as `https://search.brave.com/go/v1/<token>`. The token
  is an opaque, encrypted blob: the target cannot be read from it → dropped.
- Google: `https://www.google.<tld>/url?q=<target>` (or `url=`).
- Bing: `https://www.bing.com/ck/a?…&u=a1<base64url of the target>`.
- DuckDuckGo: `https://duckduckgo.com/l/?uddg=<percent-encoded target>` (also `//duckduckgo.com/l/?…`).
- Yandex: `https://yandex.<tld>/clck/…` / `/r/…` click links (opaque) → dropped; plain results are direct links.
- Mojeek, Mwmbl, Wikipedia: direct links.
"""

from __future__ import annotations

import base64
import binascii
import re
from urllib.parse import parse_qs, urlsplit

_MAX_DEPTH = 3  # a redirect inside a redirect (Google → DuckDuckGo → site) is unwrapped up to this many times
_GOOGLE = re.compile(r"(?:^|\.)google\.[a-z]{2,3}(?:\.[a-z]{2})?$")
_YANDEX = re.compile(r"(?:^|\.)(?:yandex|ya)\.[a-z]{2,3}(?:\.[a-z]{2})?$")


def _param(query: str, *names: str) -> str | None:
    q = parse_qs(query, keep_blank_values=False)
    for n in names:
        v = q.get(n)
        if v and v[0].strip():
            return v[0].strip()
    return None


def _bing_target(u: str | None) -> str | None:
    if not u or not u.startswith("a1"):
        return None
    raw = u[2:]
    try:
        return base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)).decode("utf-8")
    except (binascii.Error, ValueError, UnicodeDecodeError):
        return None


def _web_url(url: str | None) -> bool:
    if not url:
        return False
    p = urlsplit(url)
    return p.scheme in ("http", "https") and bool(p.hostname)


def _one(url: str) -> tuple[bool, str | None]:
    """(is a redirect, its target or None when it cannot be read)."""
    p = urlsplit(url)
    host = (p.hostname or "").lower().rstrip(".")
    path = p.path
    if path.startswith("/go/") and (not host or host.endswith("search.brave.com")):
        return True, None
    if not host:
        return False, None
    if _GOOGLE.search(host) and path == "/url":
        return True, _param(p.query, "q", "url")
    if (host == "bing.com" or host.endswith(".bing.com")) and path.startswith("/ck/"):
        return True, _bing_target(_param(p.query, "u"))
    if (host == "duckduckgo.com" or host.endswith(".duckduckgo.com")) and path in ("/l/", "/l"):
        return True, _param(p.query, "uddg")
    if _YANDEX.search(host) and (path.startswith("/clck/") or path.startswith("/r/")):
        return True, None
    return False, None


def unwrap(url: str) -> str | None:
    """The real page a result link leads to: the link itself when it is not an engine redirect, the decoded target
    when it is one, None when it is a redirect whose target cannot be read (drop that result) or not a web link."""
    url = url.strip()
    if url.startswith("//"):
        url = "https:" + url
    for _ in range(_MAX_DEPTH + 1):
        redirect, target = _one(url)
        if not redirect:
            return url if _web_url(url) else None
        if not target:
            return None
        url = target.strip()
        if url.startswith("//"):
            url = "https:" + url
    return None  # still a redirect after _MAX_DEPTH hops
