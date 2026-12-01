"""WEB evidence (HARNESS.md §7.4): query → SearXNG → filter → fetch → extract → chunk → embed → cache → rank."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import re
import unicodedata
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from datetime import date
from typing import Any
from urllib.parse import urlsplit

from pgvector import Vector

from app import db
from app.config import get_settings
from app.errors import ServiceError
from app.guard.markdown_policy import norm_url
from app.guard.url_safety import check_static, safe_get
from app.models.embeddings import doc_text, dot, embed, query_text
from app.rules.models import Rules

log = logging.getLogger(__name__)
_EMBED_CODES = ("FEATURE_UNAVAILABLE", "EMBED_FAILED")  # page failures that are not about the page


@dataclass
class WebChunk:
    id: str
    url: str
    title: str
    site_name: str
    published_at: str | None
    text: str
    injection_suspected: bool
    embedding: list[float]
    sim: float = 0.0
    snippet: bool = False  # built from the search result's title and snippet, not from the page
    trust: str = "NEUTRAL"  # web.trust level of the page's site (never shown to the model)
    fresh: float = 0.0  # web.freshness of the page's date
    rank: float = 0.0  # similarity with the trust and freshness nudges: the order chunks are used in


@dataclass
class WebEvidence:
    chunks: list[WebChunk] = field(default_factory=list)
    skipped_injection: int = 0
    pages: int = 0
    snippets: int = 0  # sources built from a search result's snippet


_SENTENCE = re.compile(r"(?<=[.?!។])\s+|\n+")
_CLAUSE = re.compile(r"[,;:]\s*")
_EDGE = '?!,.;:"“”()[]{}…'


def _light(text: str, r: Rules) -> str:
    """Courtesy words (`queryStripPatterns`) and leading filler (`fillerPrefixes`) removed, trailing ? dropped."""
    for p in r.patterns.get("web.queryStrip", []):
        text = p.sub(" ", text)
    q = re.sub(r"\s+", " ", text).strip(" ,.!")
    changed = True
    while changed:
        changed = False
        for f in sorted(r.harness["web"]["fillerPrefixes"], key=len, reverse=True):
            m = re.match(rf"^\s*{re.escape(f)}\b[\s,:]*", q, re.IGNORECASE)
            if m and m.end() < len(q):
                q, changed = q[m.end() :], True
    return q.strip().rstrip("?").strip()


def _tokens(text: str) -> list[str]:
    return [t for t in (x.strip(_EDGE) for x in text.split()) if t]


def _words(r: Rules, key: str) -> set[str]:
    return {str(w).casefold() for w in r.harness["web"]["query"].get(key) or []}


def _content(r: Rules, tokens: list[str]) -> list[str]:
    """The words that say what the question is about (not filler, pronouns or time/degree words)."""
    skip = _words(r, "dropWords") | _words(r, "pronouns") | _words(r, "modifierWords")
    return [t for t in tokens if t.casefold() not in skip]


def _question_part(text: str, r: Rules) -> tuple[str, str | None]:
    """One sentence: the last one that is a question (knowledge or search signal), else the first; a long sentence is
    cut to its last clause that is a question ("i have a test tmr and dont get it, like who was pol pot"). Also the
    sentence before it that is a question, if any (what a pronoun in the chosen one refers to)."""
    pats = [p for k in ("web.search.knowledge", "web.search.signals") for p in r.patterns.get(k, [])]
    asks = lambda t: any(p.search(t) for p in pats)  # noqa: E731
    parts = [x.strip() for x in _SENTENCE.split(text) if x and x.strip()] or [text.strip()]
    asking = [x for x in parts if asks(x)]
    part = asking[-1] if asking else parts[0]
    earlier = next((x for x in reversed(parts[: parts.index(part)]) if asks(x)), None)
    if len(_content(r, _tokens(part))) > int(r.harness["web"]["query"]["longSentenceWords"]):
        clauses = [x for x in _CLAUSE.split(part) if x.strip() and asks(x)]
        if clauses and _content(r, _tokens(clauses[-1])):
            part = clauses[-1]
    return part, earlier


def _ellipsis(text: str, r: Rules) -> bool:
    return any(p.search(_light(text, r)) for p in r.patterns.get("web.query.ellipsis", []))


def continuation(text: str, r: Rules) -> str | None:
    """How the message continues the last question, or None when it stands alone (or names nothing to continue
    with: "ok", "why?"): "ELLIPSIS" ("and germany?", "thx, what about tomorrow"), "MODIFIER" (only time/degree
    words: "right now") or "PRONOUN" (a pronoun with little else: "how old is he", "who was his wife")."""
    toks = _tokens(_light(text, r))
    content = _content(r, toks)
    mods = _words(r, "modifierWords")
    if _ellipsis(text, r) and (content or any(t.casefold() in mods for t in toks)):
        return "ELLIPSIS"  # a bare "and?" asks to go on with the answer: not a new search
    if not content:
        return "MODIFIER" if any(t.casefold() in _words(r, "modifierWords") for t in toks) else None
    pron = _words(r, "pronouns")
    limit = int(r.harness["web"]["query"]["contextMaxContentWords"])
    asks = "?" in text or any(p.search(text) for p in r.patterns.get("web.search.knowledge", []))
    return "PRONOUN" if asks and any(t.casefold() in pron for t in toks) and len(content) <= limit else None


def continues(text: str, r: Rules) -> bool:
    return continuation(text, r) is not None


def needs_context(text: str, r: Rules) -> bool:
    """The message cannot be searched on its own: it continues the last question, or names nothing at all."""
    return continues(text, r) or not _content(r, _tokens(_light(text, r)))


def resolve(topic: str, text: str, r: Rules) -> str:
    """The last question with the missing part filled in, as one phrase (not two sentences):
    - only time/degree words replace the question's own ("weather in phnom penh today" + "what about tomorrow" →
      "weather in phnom penh tomorrow");
    - an ellipsis with something new replaces what followed the question's last preposition ("capital of france" +
      "and germany?" → "capital of germany"); a phrase with its own preposition replaces the same kind of phrase
      ("world cup in 2022" + "and in 2018?") or is added ("weather in phnom penh" + "and in 2020?");
    - otherwise the new words are added ("prime minister of cambodia" + "how old is he" → "… how old")."""
    preps, mods = _words(r, "prepositions"), _words(r, "modifierWords")
    keep_out = _words(r, "pronouns") | {"and", "or", "but", "also", "so", "then", "what", "about", "same", "with"}
    t_tok = _tokens(_light(topic, r))
    n_tok = [t for t in _tokens(_light(text, r)) if t.casefold() not in keep_out]
    if n_tok and not _content(r, n_tok) and any(t.casefold() in mods for t in n_tok):
        return " ".join([t for t in t_tok if t.casefold() not in mods] + n_tok)
    own = next((i for i, t in enumerate(n_tok) if t.casefold() in preps), None)
    if own is not None:  # "how much is an iphone 15 in usd" + "how much is that in riel": the new phrase replaces
        same = [i for i, t in enumerate(t_tok) if t.casefold() == n_tok[own].casefold()]  # the old one
        tail, old = n_tok[own + 1 :], t_tok[same[-1] + 1 :] if same else []
        # only a phrase of the same kind: "in 2022" → "in 2018", but "in phnom penh" + "and in 2020?" adds the year
        if same and tail and old and any(t.isdigit() for t in tail) == any(t.isdigit() for t in old):
            return " ".join(t_tok[: same[-1]] + n_tok[own:])
    if _ellipsis(text, r) and _content(r, n_tok) and not any(t.casefold() in preps for t in n_tok):
        last = max((i for i, t in enumerate(t_tok[:-1]) if t.casefold() in preps), default=None)
        if last is not None:
            return " ".join(t_tok[: last + 1] + n_tok)
    return " ".join(t_tok + n_tok)


def _clean(text: str, r: Rules) -> str:
    """Every query: filler, courtesy and pronouns out, a few words, at most `queryMaxChars`."""
    w = r.harness["web"]
    toks = _tokens(_light(text, r))
    drop = _words(r, "dropWords") | _words(r, "pronouns")
    kept = [t for t in toks if t.casefold() not in drop]
    if len(_content(r, toks)) < int(w["query"]["queryMinWords"]):  # "what is spring": keep the question words
        kept = [t for t in toks if t.casefold() not in _words(r, "pronouns")] or toks
    seen: set[str] = set()
    kept = [t for t in kept if not (t.casefold() in seen or seen.add(t.casefold()))]  # no repeated word
    q = " ".join(kept[: int(w["queryMaxWords"])])
    return q[: int(w["queryMaxChars"])].strip()


def build_query(message: str, topic: str | None, r: Rules, *, follow_up: bool = False) -> str:
    """§7.4 step 1. `topic` is the last real question (followup.topic), never just the previous message. A pure
    follow-up ("tell me more", "check the web") searches the topic; a message that cannot stand alone is resolved
    against it; any other message is searched on its own."""
    if follow_up and topic:
        return _clean(_question_part(topic, r)[0], r)
    part, earlier = _question_part(message, r)
    if needs_context(part, r) and (
        earlier or topic
    ):  # "What is Angkor Wat? Also, who built it?" uses its own first part
        return _clean(resolve(earlier or _question_part(topic or "", r)[0], part, r), r)
    return _clean(part, r) or _clean(message, r)


def simpler_query(query: str, r: Rules) -> str | None:
    """The retry query: `web.retryDropWords` removed ("what is the weather like in cambodia" → "weather cambodia").
    None when nothing would change or too little is left."""
    drop = {str(x).casefold() for x in r.harness["web"].get("retryDropWords") or []}
    words = [t for t in (x.strip('?!,.;:"“”()') for x in query.split()) if t and t.casefold() not in drop]
    q = " ".join(words).strip(" .")
    if len(words) < int(r.harness["web"].get("retryMinWords") or 1) or q.casefold() == query.casefold().strip(" ?."):
        return None
    return q


# Text the UI shows (live view, source titles) never carries control or format characters: Unicode categories Cc,
# Cf (bidi controls, zero-width, soft hyphen, interlinear annotation, tags), Zl, Zp.
_DROP_CATEGORIES = {"Cc", "Cf", "Zl", "Zp"}
_HOST = re.compile(r"^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$")
EVENT_TITLE_CHARS = 120  # API_CONTRACT StatusEvent.web: titles are plain text of at most 120 characters
EVENT_MAX_RESULTS = 8  # and at most 8 results


def _plain(text: str) -> str:
    """Characters of the dropped categories (and the tag block U+E0000–E007F) become spaces; whitespace collapsed."""
    kept = (" " if unicodedata.category(ch) in _DROP_CATEGORIES or 0xE0000 <= ord(ch) <= 0xE007F else ch for ch in text)
    return " ".join("".join(kept).split())


def display_title(text: str | None, limit: int = EVENT_TITLE_CHARS) -> str:
    """Plain one-line text: control and format characters removed, whitespace collapsed, at most `limit` chars."""
    t = _plain(text or "")
    return t if len(t) <= limit else t[: limit - 1].rstrip() + "…"


def display_domain(url: str) -> str:
    """The host name only (IDN as punycode), or "" when what is left is not a valid host name."""
    host = _plain(site_of(url)).replace(" ", "")
    try:
        host = host.encode("idna").decode("ascii").lower()
    except (UnicodeError, ValueError):
        return ""
    return host if _HOST.match(host) else ""


def site_of(url: str) -> str:
    host = (urlsplit(url).hostname or "").lower()
    return host.removeprefix("www.")


_MOBILE_LABELS = {"m", "mobile", "amp"}  # en.m.wikipedia.org is the same page as en.wikipedia.org
_TRACKING = re.compile(r"^(utm_\w+|fbclid|gclid|ref|ref_src)$", re.IGNORECASE)
_DOMAIN_LIKE = re.compile(r"^[\w-]+(\.[\w-]+)+$")


def page_key(url: str) -> str:
    """The same page whatever form its link has: no scheme, no www./m. label, no fragment, no tracking parameters,
    no trailing "/", path percent-decoded. "" for a link norm_url refuses."""
    from urllib.parse import parse_qsl, unquote, urlencode

    n = norm_url(url)
    if not n:
        return ""
    p = urlsplit(n)
    host = ".".join(x for x in (p.hostname or "").removeprefix("www.").split(".") if x not in _MOBILE_LABELS)
    port = f":{p.port}" if p.port else ""
    query = urlencode([(k, v) for k, v in parse_qsl(p.query, keep_blank_values=True) if not _TRACKING.match(k)])
    return f"{host}{port}{unquote(p.path).rstrip('/')}" + (f"?{query}" if query else "")


def page_site(url: str) -> str:
    """site_of without a mobile label (en.m.wikipedia.org → en.wikipedia.org)."""
    return ".".join(x for x in site_of(url).split(".") if x not in _MOBILE_LABELS)


def same_site_names(sources: list[dict[str, Any]]) -> None:
    """Display data: one name per site. A source named by its bare domain ("en.wikipedia.org", its page could not be
    read) takes the name another source of the same site carries ("Wikipedia"). Changes `siteName` in place."""
    best: dict[str, str] = {}
    for s in sources:
        name = str(s.get("siteName") or "")
        if name and not _DOMAIN_LIKE.match(name):
            best.setdefault(page_site(str(s.get("url") or "")), name)
    for s in sources:
        name = str(s.get("siteName") or "")
        if not name or _DOMAIN_LIKE.match(name):
            s["siteName"] = best.get(page_site(str(s.get("url") or "")), name)


def _allowed(url: str, r: Rules) -> bool:
    w = r.harness["web"]
    if not check_static(url, "WEB").ok:
        return False
    path = urlsplit(url).path.lower()
    if any(path.endswith(ext) for ext in w["skipExtensions"]):
        return False
    site = site_of(url)
    blocked = [d.lower().removeprefix("www.") for d in (r.guardrails.get("web") or {}).get("blockedDomains") or []]
    return not any(site == d or site.endswith("." + d) for d in blocked)


async def _cached(url_hash: str, hours: int) -> list[WebChunk] | None:
    async with db.pool().connection() as conn:
        cur = await conn.execute(
            "SELECT id, url, title, site_name, published_at, text, injection_suspected, embedding FROM chunks "
            "WHERE source = 'WEB' AND url_hash = %s AND fetched_at > now() - make_interval(hours => %s) "
            "ORDER BY ordinal",
            (url_hash, hours),
        )
        rows = await cur.fetchall()
    if not rows:
        return None
    return [WebChunk(str(x[0]), x[1], x[2] or "", x[3] or "", x[4], x[5], bool(x[6]), x[7].to_list()) for x in rows]


async def _snippet_chunk(res: dict[str, Any], r: Rules) -> WebChunk | None:
    """A lower-trust source from a search result's title and snippet (HARNESS.md §7.4 step 5a): normalised and
    injection-checked like page text; not stored in `chunks`. None when the snippet is too short to say anything."""
    from app.guard.engine import untrusted_score
    from app.harness.normalize import normalize

    w = r.harness["web"]
    content = normalize(str(res.get("content") or ""), r.guardrails).strip()
    if len(content) < int(w.get("snippetMinChars") or 60):
        return None
    title = normalize(str(res.get("title") or ""), r.guardrails).strip()[:500]
    text = (f"{title}: {content}" if title else content)[: int(w.get("snippetMaxChars") or 600)]
    (vec,) = await embed([doc_text(title, text)])
    flagged = untrusted_score(r, text) >= float(r.guardrails["classifiers"]["injection"]["threshold"])
    url = str(res["url"])
    pub = str(res.get("publishedDate") or "")[:40] or None
    site = snippet_site_name(title, str(res.get("engine") or ""), r) if res.get("snippetOnly") else site_of(url)
    return WebChunk("", url, title or site, site[:255], pub, text, flagged, vec, snippet=True)


def snippet_site_name(title: str, engine: str, r: Rules) -> str:
    """The site a snippet-only result comes from (its link is the search engine's redirect, without the real host):
    the site name at the end of the title ("Cambodia Current Weather | AccuWeather" → "AccuWeather"), else the search
    engine's name ("Brave Search"). rules/harness.yaml → web.snippetSiteName."""
    cfg = r.harness["web"].get("snippetSiteName") or {}
    t = _plain(title).strip()
    if not t.endswith(("...", "…")):
        for sep in cfg.get("separators") or []:
            head, found, tail = t.rpartition(str(sep))
            tail = tail.strip()
            if found and head.strip() and tail:
                if len(tail.split()) <= int(cfg.get("maxWords") or 3) and len(tail) <= int(cfg.get("maxChars") or 32):
                    return tail
                break  # the last part is a long phrase, not a site name
    names = cfg.get("engineNames") or {}
    return str(names.get(engine) or cfg.get("fallback") or "Search result")


async def _fetch_page(url: str, title_hint: str, published: str | None, r: Rules) -> list[WebChunk]:
    from app.guard.engine import untrusted_score
    from app.harness.language import detect_language
    from app.harness.normalize import normalize
    from app.rag.chunking import chunk_pages
    from app.web.extract import extract

    w = r.harness["web"]
    s = get_settings()
    url_hash = hashlib.sha256(norm_url(url).encode()).hexdigest()
    cached = await _cached(url_hash, int(w["cacheHours"]))
    if cached is not None:
        return cached
    try:
        page = await safe_get(
            url,
            headers={
                "User-Agent": f"StudyAssistantBot/1.0 (+{s.public_url})",
                "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9",
            },
            max_bytes=int(w["maxPageBytes"]),
            time_limit=float(w["fetchTimeoutSeconds"]),
            max_redirects=int(w["maxRedirects"]),
        )
    except Exception as e:  # noqa: BLE001 — any fetch failure (blocked URL, network, TLS) skips the result
        log.info("skip %s: %s", site_of(url), getattr(e, "reason", type(e).__name__))
        return []
    if page.status != 200 or page.content_type not in w["allowedContentTypes"]:
        return []
    try:
        ex = await extract(page.body, page.charset, page.content_type, page.url)
    except Exception as e:  # noqa: BLE001 — one unreadable page must not fail the whole search
        log.info("skip %s: extract failed (%s)", site_of(url), type(e).__name__)
        return []
    if not ex:
        return []
    text = normalize(ex["text"], r.guardrails)
    if len(text) < int(w["minPageChars"]):
        return []
    title = (ex.get("title") or title_hint or site_of(url))[:500]
    site = site_of(page.url)[:255]
    pub = str(ex.get("date") or published or "")[:40] or None
    harness = {**r.harness, "chunking": {**r.harness["chunking"], "targetTokens": int(w["chunkTokens"])}}
    pieces = chunk_pages([text], False, harness)[: int(w.get("maxChunksEmbeddedPerPage") or 10**6)]
    if not pieces:
        return []
    vecs = await embed([doc_text(title, c.text) for c in pieces])
    threshold = float(r.guardrails["classifiers"]["injection"]["threshold"])
    out: list[WebChunk] = []
    async with db.pool().connection() as conn:
        await conn.execute("DELETE FROM chunks WHERE source = 'WEB' AND url_hash = %s", (url_hash,))
        for c, v in zip(pieces, vecs, strict=True):
            flagged = untrusted_score(r, c.text) >= threshold
            cur = await conn.execute(
                "INSERT INTO chunks (user_id, document_id, source, ordinal, page, start_char, end_char, text, "
                "language, injection_suspected, url, url_hash, title, site_name, published_at, fetched_at, embedding) "
                "VALUES (NULL, NULL, 'WEB', %s, NULL, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now(), %s) RETURNING id",
                (
                    c.ordinal,
                    c.start,
                    c.end,
                    c.text,
                    detect_language(c.text, r.harness),
                    flagged,
                    page.url[:2000],
                    url_hash,
                    title,
                    site,
                    pub,
                    Vector(v),
                ),
            )
            row = await cur.fetchone()
            out.append(WebChunk(str(row[0]), page.url, title, site, pub, c.text, flagged, v))  # type: ignore[index]
    return out


_SEARCH_CACHE: dict[tuple[str, int], tuple[float, list[dict[str, Any]]]] = {}
_SEARCH_CACHE_MAX = 128
_search_locks: dict[int, asyncio.Lock] = {}  # one per event loop (tests run several loops)
_last_search = 0.0  # monotonic time of the last request sent to SearXNG


def _cache_key(query: str, safesearch: int) -> tuple[str, int]:
    return " ".join(unicodedata.normalize("NFKC", query).casefold().split()), safesearch


async def search_results(query: str, safesearch: int, r: Rules) -> list[dict[str, Any]]:
    """Step 2. Raises ServiceError(WEB_UNAVAILABLE) when SearXNG is unreachable or its engines refuse requests.

    The same query within `web.searchCacheSeconds` reuses the earlier result (a failure is never kept); requests to
    SearXNG are at least `web.minSecondsBetweenSearches` apart (a later one waits its turn)."""
    global _last_search
    from app.web.searxng import search

    w = r.harness["web"]
    ttl = float(w.get("searchCacheSeconds") or 0)
    gap = float(w.get("minSecondsBetweenSearches") or 0)
    key = _cache_key(query, safesearch)
    loop = asyncio.get_running_loop()
    hit = _SEARCH_CACHE.get(key)
    if hit and loop.time() - hit[0] < ttl:
        return [dict(x) for x in hit[1]]
    lock = _search_locks.setdefault(id(loop), asyncio.Lock())
    async with lock:
        hit = _SEARCH_CACHE.get(key)  # a request for the same query that waited for the lock
        if hit and loop.time() - hit[0] < ttl:
            return [dict(x) for x in hit[1]]
        wait = _last_search + gap - loop.time() if _last_search else 0.0
        if wait > 0:
            await asyncio.sleep(wait)
        try:
            found = await search(query, safesearch, int(w["maxResults"]), float(w.get("searchTimeoutSeconds") or 10))
        finally:
            _last_search = loop.time()
        if ttl > 0:
            if len(_SEARCH_CACHE) >= _SEARCH_CACHE_MAX:
                now = loop.time()
                for k in [k for k, (t, _) in _SEARCH_CACHE.items() if now - t >= ttl] or [next(iter(_SEARCH_CACHE))]:
                    _SEARCH_CACHE.pop(k, None)
            _SEARCH_CACHE[key] = (loop.time(), [dict(x) for x in found])
        return found


def pick_pages(
    results: list[dict[str, Any]], r: Rules, *, current: bool = False, today: date | None = None
) -> list[dict[str, Any]]:
    """Step 3: the results that will be read, in order (block-list sites dropped, ordered by rank + trust
    (+ freshness for a current-info question), allowed, no duplicates, per-domain cap, page cap)."""
    from app.web.trust import order_results

    w = r.harness["web"]
    picked: list[dict[str, Any]] = []
    per_domain: dict[str, int] = {}
    seen: set[str] = set()
    for res in order_results(results, r, current=current, today=today):
        url = res["url"]
        key = page_key(url)
        if not key or key in seen or not _allowed(url, r):
            continue
        site = site_of(url) if not res.get("snippetOnly") else f"snippet:{key}"  # each snippet is its own source
        if per_domain.get(site, 0) >= int(w["maxPerDomain"]):
            continue
        seen.add(key)
        per_domain[site] = per_domain.get(site, 0) + 1
        picked.append(res)
        if len(picked) >= int(w["maxPagesToFetch"]):
            break
    return picked


def result_rows(picked: list[dict[str, Any]]) -> list[dict[str, str]]:
    """StatusEvent.web.results: title + domain only, at most 8, in reading order."""
    return [
        {"title": display_title(p.get("title") or display_domain(p["url"])), "domain": display_domain(p["url"])}
        for p in picked[:EVENT_MAX_RESULTS]
    ]


PageEvent = Callable[[int, str], None]  # (index in the picked list, "OPENING" | "READ" | "SKIPPED")


async def gather(
    query: str,
    results: list[dict[str, Any]],
    r: Rules,
    on_page: PageEvent | None = None,
    *,
    picked: bool = False,
    drop_flagged: bool = True,
    today: date | None = None,
) -> WebEvidence:
    """Steps 3–8: filter, fetch, extract, chunk, embed, cache, rank. `on_page` hears each page start and end;
    `picked=True` means `results` already went through pick_pages."""
    w = r.harness["web"]
    pages_in = results if picked else pick_pages(results, r)

    async def one(i: int, p: dict[str, Any]) -> list[WebChunk]:
        if on_page:
            on_page(i, "OPENING")
        ok = False
        try:
            out: list[WebChunk] = []
            if not p.get("snippetOnly"):
                try:
                    out = await _fetch_page(p["url"], p["title"], p.get("publishedDate"), r)
                except ServiceError as e:
                    if e.code in _EMBED_CODES:
                        raise
                except Exception as e:  # noqa: BLE001 — a page that fails in any way is just skipped
                    log.info("skip %s: %s", site_of(p["url"]), type(e).__name__)
            ok = any(not c.injection_suspected for c in out)
            if not ok:  # no usable page text: the search result's own title and snippet
                snip = await _snippet_chunk(p, r)
                out = out + ([snip] if snip else [])
            return out
        finally:
            if on_page:
                on_page(i, "READ" if ok else "SKIPPED")

    fetched = await asyncio.gather(*[one(i, p) for i, p in enumerate(pages_in)], return_exceptions=True)
    pages = [p if isinstance(p, list) else [] for p in fetched]  # a page that fails in any way is just skipped
    embed_errors = [e for e in fetched if isinstance(e, ServiceError) and e.code in _EMBED_CODES]
    if embed_errors and (embed_errors[0].code == "FEATURE_UNAVAILABLE" or not any(pages)):
        # Not "no results": the pages could not be embedded (model not installed, or Ollama down) — say so.
        raise embed_errors[0]
    ev = WebEvidence(pages=sum(1 for p in pages if any(not c.snippet for c in p)))
    ev.snippets = sum(1 for p in pages for c in p if c.snippet and not c.injection_suspected)
    if not any(pages):
        return ev
    from app.web import trust

    (qv,) = await embed([query_text(query)])
    weight = float(w.get("snippetWeight") or 1.0)
    ranked: list[WebChunk] = []
    for chunks in pages:
        for c in chunks:
            c.sim = dot(qv, c.embedding) * (weight if c.snippet else 1.0)
            c.trust = trust.level(c.url, r)  # a snippet-only result's link is the engine's own: NEUTRAL
            c.fresh = trust.freshness(c.published_at, today, r)
            c.rank = trust.rerank_score(c.sim, c.trust, c.fresh, r)
        # rules panel: protect.prompt_injection off keeps flagged chunks
        keep = [c for c in chunks if not (drop_flagged and c.injection_suspected)]
        ev.skipped_injection += len(chunks) - len(keep)
        ranked += sorted(keep, key=lambda c: c.rank, reverse=True)[: int(w["maxChunksPerPage"])]
    ev.chunks = sorted(ranked, key=lambda c: c.rank, reverse=True)[: int(w["maxChunks"])]
    return ev


async def gather_stream(
    query: str, picked: list[dict[str, Any]], r: Rules, *, drop_flagged: bool = True, today: date | None = None
) -> AsyncIterator[tuple[str, Any]]:
    """gather() with live progress: yields ("page", {index, total, title, domain, state}) as pages start and end
    (they interleave: pages are fetched in parallel), then ("evidence", WebEvidence). Adds no waiting; closing the
    stream cancels the fetches."""
    queue: asyncio.Queue[tuple[int, str]] = asyncio.Queue()
    task = asyncio.ensure_future(
        gather(
            query,
            picked,
            r,
            lambda i, st: queue.put_nowait((i, st)),
            picked=True,
            drop_flagged=drop_flagged,
            today=today,
        )
    )
    rows = result_rows(picked)
    total = len(rows)
    try:
        while True:
            if queue.empty():
                if task.done():
                    break
                getter = asyncio.ensure_future(queue.get())
                done, _ = await asyncio.wait({task, getter}, return_when=asyncio.FIRST_COMPLETED)
                if getter not in done:
                    getter.cancel()
                    continue
                i, state = getter.result()
            else:
                i, state = queue.get_nowait()
            if i < total:
                yield "page", {"index": i, "total": total, **rows[i], "state": state}
        yield "evidence", task.result()
    finally:
        if not task.done():
            task.cancel()


async def purge_old(hours: int) -> int:
    async with db.pool().connection() as conn:
        cur = await conn.execute(
            "DELETE FROM chunks WHERE source = 'WEB' AND fetched_at < now() - make_interval(hours => %s)", (hours,)
        )
        return cur.rowcount or 0
