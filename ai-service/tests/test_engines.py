# ruff: noqa: F811 — the fixtures imported from test_features / test_web_default are used as parameters
"""Search engines in turn, rate limits, back-off, near-identical cache keys and Wikipedia asked directly
(rules/harness.yaml → web.engines, web.wikipedia; app/web/engines.py, app/web/wikipedia.py). Fakes only."""

from __future__ import annotations

import asyncio
import copy
import json
import logging
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from app.errors import ServiceError
from app.guard import url_safety
from app.guard.url_safety import Fetched
from app.rules.loader import RulesInvalid, load_rules
from app.web import engines, evidence, searxng, trust, wikipedia
from tests.conftest import RULES_DIR
from tests.test_features import _events, isolated, live, rembg_home, up  # noqa: F401
from tests.test_web_default import _req, web  # noqa: F401


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


@pytest.fixture
def clock(monkeypatch):
    c = Clock()
    monkeypatch.setattr(engines, "_clock", c)
    return c


def _rows(n: int, tag: str) -> list[dict]:
    return [{"url": f"https://{tag}{i}.example.org/a", "title": f"{tag}{i}", "content": "text"} for i in range(n)]


@pytest.fixture
def sx(monkeypatch, rules):
    """A fake SearXNG that answers per engine: state["answers"][engine] is a list of rows or a ServiceError."""
    state: dict = {"calls": [], "answers": {}}

    async def search(query, safesearch, limit, wait_seconds=10.0, engines=None):
        (name,) = engines
        state["calls"].append((name, query))
        a = state["answers"].get(name, _rows(5, name))
        if isinstance(a, BaseException):
            raise a
        return copy.deepcopy(a)

    monkeypatch.setattr(searxng, "search", search)
    monkeypatch.setitem(rules.harness["web"], "minSecondsBetweenSearches", 0)
    return state


def _refusing(*errors: str) -> ServiceError:
    return ServiceError(
        "WEB_UNAVAILABLE", "refusing", 503, {"retryable": True, "reason": "ENGINES_REFUSING", "errors": list(errors)}
    )


# ---------------------------------------------------------------- one engine per query, in turn


async def test_english_queries_take_the_engines_in_turn(sx, rules, clock):
    for i in range(5):
        await evidence.search_results(f"question number {i} about rivers", 1, rules)
    assert [c[0] for c in sx["calls"]] == ["brave", "yandex", "mojeek", "mwmbl", "brave"]


async def test_khmer_queries_use_the_khmer_engines(sx, rules, clock):
    for q in ("ប្រវត្តិប្រាសាទអង្គរវត្ត", "ទន្លេមេគង្គ", "ភ្នំពេញ"):
        await evidence.search_results(q, 1, rules)
    assert [c[0] for c in sx["calls"]] == ["brave", "yandex", "brave"]


async def test_a_second_engine_only_when_the_first_finds_little(sx, rules, clock):
    found = await evidence.search_results("angkor wat history", 1, rules)
    assert [c[0] for c in sx["calls"]] == ["brave"] and len(found) == 5  # 5 ≥ thinResults (4): one engine
    sx["answers"]["yandex"] = _rows(2, "y")
    sx["answers"]["mojeek"] = _rows(3, "y")  # y0..y2: y0, y1 are the same pages as yandex's
    info: list = []
    found = await evidence.search_results("mekong river length", 1, rules, info=info)
    assert [c[0] for c in sx["calls"]][1:] == ["yandex", "mojeek"]
    assert [f["title"] for f in found] == ["y0", "y1", "y2"]  # merged, the same page once
    assert info == [{"engine": "yandex", "results": 2}, {"engine": "mojeek", "results": 3}]


async def test_a_failing_engine_hands_over_to_the_next(sx, rules, clock):
    sx["answers"]["brave"] = _refusing("timeout")
    info: list = []
    found = await evidence.search_results("tonle sap lake", 1, rules, info=info)
    assert [c[0] for c in sx["calls"]] == ["brave", "yandex"] and found
    assert info[0] == {"engine": "brave", "error": "timeout"} and info[1]["results"] == 5
    assert engines.why_not("brave", rules) is None  # a timeout is not a refusal: no back-off


async def test_searxng_down_is_not_handed_over(sx, rules, clock):
    sx["answers"]["brave"] = ServiceError("WEB_UNAVAILABLE", "Web search is unavailable.", 503, {"retryable": True})
    with pytest.raises(ServiceError):
        await evidence.search_results("tonle sap lake", 1, rules)
    assert [c[0] for c in sx["calls"]] == ["brave"]  # no other engine can help when SearXNG itself is down


async def test_nothing_found_after_a_failure_is_nothing_found(sx, rules, clock):
    sx["answers"]["brave"] = _refusing("timeout")
    sx["answers"]["yandex"] = []
    assert await evidence.search_results("zzqx", 1, rules) == []


# ---------------------------------------------------------------- limits and back-off


async def test_per_engine_limit_per_minute(sx, rules, clock):
    for _ in range(4):  # brave's limit is 4 a minute
        engines.note_sent("brave", total=False)
        clock.t += 5
    info: list = []
    await evidence.search_results("query about rivers", 1, rules, info=info)
    assert info[0] == {"engine": "brave", "skipped": "RATE_LIMITED"}  # its turn, but at its limit: passed over
    assert sx["calls"][-1][0] == "yandex"
    clock.t += 60
    assert engines.why_not("brave", rules) is None  # a minute later it may be asked again
    for _ in range(6):  # the other engines allow 6 a minute
        engines.note_sent("mwmbl", total=False)
    assert engines.why_not("mwmbl", rules) == "RATE_LIMITED"


async def test_per_hour_limit(rules, clock):
    for _ in range(60):
        engines.note_sent("brave", total=False)
        clock.t += 55  # never 4 in one minute, all within the hour
    assert engines.why_not("brave", rules) == "RATE_LIMITED"
    clock.t += 3600
    assert engines.why_not("brave", rules) is None


async def test_overall_limit_across_engines(sx, rules, clock):
    for i in range(12):
        await evidence.search_results(f"topic {i} river", 1, rules)
    info: list = []
    with pytest.raises(ServiceError) as e:
        await evidence.search_results("topic 12 river", 1, rules, info=info)
    assert e.value.extra["reason"] == "ENGINES_REFUSING" and e.value.extra["errors"] == ["rate limited"]
    assert info and info[0]["skipped"] == "TOTAL_LIMITED" and len(sx["calls"]) == 12
    clock.t += 61
    assert await evidence.search_results("topic 13 river", 1, rules)


async def test_back_off_after_a_refusal_doubles_and_resets(sx, rules, clock):
    sx["answers"]["brave"] = _refusing("too many requests")
    info: list = []
    await evidence.search_results("first topic here", 1, rules, info=info)
    assert info[0] == {"engine": "brave", "error": "too many requests", "backoffSeconds": 900}  # 15 min
    assert engines.why_not("brave", rules) == "BACKED_OFF"
    info = []
    await evidence.search_results("second topic here", 1, rules, info=info)
    assert info[0]["engine"] == "yandex"  # brave is passed over while backed off; its turn is not re-tried
    clock.t += 901
    engines._turn["EN"] = 0  # brave's turn again, after its back-off
    await evidence.search_results("third topic here", 1, rules)
    assert engines.snapshot()["brave"]["backedOffSeconds"] == 1800  # refused again: 30 min
    assert engines.note_refused("brave", rules) == 3600 and engines.note_refused("brave", rules) == 7200
    assert engines.note_refused("brave", rules) == 7200  # capped at 2 h
    engines.note_ok("brave")
    assert engines.why_not("brave", rules) is None and engines.snapshot()["brave"]["refusals"] == 0


@pytest.mark.parametrize(
    ("errors", "refusal"),
    [
        (["Suspended: CAPTCHA"], True),
        (["too many requests"], True),
        (["Suspended: too many requests"], True),
        (["access denied"], True),
        (["HTTP error 429"], True),
        (["timeout"], False),
        (["HTTP connection error"], False),
    ],
)
def test_what_counts_as_a_refusal(rules, errors, refusal):
    assert engines.is_refusal(errors, rules) is refusal


def test_a_longer_retry_after_wins(rules, clock):
    assert engines.note_refused("wikipedia", rules, retry_after=7200) == 7200
    assert engines.note_refused("wikipedia", rules, retry_after=5) == 1800  # our own (second) wait is longer


# ---------------------------------------------------------------- cache keys


def test_near_identical_queries_share_a_key(rules):
    k = evidence._cache_key
    assert k("What is photosynthesis?", 1, rules) == k("photosynthesis, what is it", 1, rules)
    assert k("Who built Angkor Wat", 1, rules) == k("angkor wat: who built it?", 1, rules)
    assert k("angkor wat", 1, rules) != k("angkor wat history", 1, rules)
    assert k("angkor wat", 1, rules) != k("angkor wat", 2, rules)  # another safe-search level
    assert k("angkor wat", 1, rules) != k("angkor wat", 1, rules, True)  # with or without Wikipedia
    assert k("what is it", 1, rules) == ("is it what", 1, False)  # only filler: its own words
    assert k("ប្រវត្តិ  អង្គរវត្ត", 1, rules) == k("ប្រវត្តិ អង្គរវត្ត", 1, rules)  # Khmer: spaces evened out
    assert k("ប្រវត្តិ អង្គរវត្ត", 1, rules) != k("អង្គរវត្ត ប្រវត្តិ", 1, rules)


async def test_a_near_identical_query_is_not_searched_again(sx, rules, clock):
    await evidence.search_results("What is photosynthesis?", 1, rules)
    info: list = []
    await evidence.search_results("photosynthesis — what is it", 1, rules, info=info)
    assert len(sx["calls"]) == 1 and info == [{"engine": "cache", "results": 5}]


# ---------------------------------------------------------------- SearXNG is asked for one engine


async def test_searxng_is_asked_for_the_engine_without_a_category(monkeypatch):
    seen: list = []
    real = httpx.AsyncClient

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(dict(req.url.params))
        return httpx.Response(200, json={"results": [], "unresponsive_engines": []})

    monkeypatch.setattr(searxng.httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler), **kw))
    await searxng.search("q", 1, 8, engines=["yandex"])
    await searxng.search("q", 1, 8)
    assert seen[0]["engines"] == "yandex" and "categories" not in seen[0]
    assert seen[1]["categories"] == "general" and "engines" not in seen[1]


# ---------------------------------------------------------------- Wikipedia asked directly


@pytest.mark.parametrize(
    ("text", "intents", "want"),
    [
        ("What is photosynthesis?", [], True),
        ("who was Jayavarman VII", [], True),
        ("whats a noun", [], True),
        ("define osmosis", [], True),
        ("what does 'ubiquitous' mean", [], True),
        ("who invented the telephone", [], True),
        ("អ្វីទៅជារស្មីសំយោគ", [], True),
        ("តើ ជ័យវរ្ម័នទី៧ ជានរណា", [], True),
        ("What is the weather in Phnom Penh today?", ["CURRENT_INFO"], False),
        ("how do plants grow", [], False),
        ("price of gold", ["CURRENT_INFO"], False),
    ],
)
def test_which_questions_ask_wikipedia(rules, text, intents, want):
    assert wikipedia.wanted(text, intents, rules) is want


ARTICLE = "Photosynthesis is the process by which plants use light to make sugar. " * 10


def _api(pages: list | None = None, error: dict | None = None) -> bytes:
    body: dict = {"batchcomplete": True}
    if error:
        body["error"] = error
    else:
        body["query"] = {"pages": pages if pages is not None else []}
    return json.dumps(body).encode()


def _page(title="Photosynthesis", text=ARTICLE, host="en.wikipedia.org", **extra) -> dict:
    return {"pageid": 1, "title": title, "extract": text, "fullurl": f"https://{host}/wiki/{title}", **extra}


@pytest.fixture
def wiki(monkeypatch):
    """A fake safe_get for the MediaWiki API: state["reply"] is a Fetched, or a function of the URL."""
    state: dict = {"urls": [], "headers": [], "reply": None, "active": 0, "most": 0}

    async def safe_get(url, **kw):
        state["urls"].append(url)
        state["headers"].append(kw.get("headers") or {})
        state["active"] += 1
        state["most"] = max(state["most"], state["active"])
        await asyncio.sleep(0.01)
        state["active"] -= 1
        reply = state["reply"]
        if isinstance(reply, BaseException):
            raise reply
        if callable(reply):
            reply = reply(url)
        return reply or Fetched(url, 200, "application/json", "utf-8", _api([_page()]))

    monkeypatch.setattr(url_safety, "safe_get", safe_get)
    return state


async def test_wikipedia_gives_the_article_with_our_user_agent_only(wiki, rules, clock):
    info: list = []
    (res,) = await wikipedia.lookup("photosynthesis", rules, info)
    assert res["url"] == "https://en.wikipedia.org/wiki/Photosynthesis" and res["engine"] == "wikipedia"
    assert res["text"].startswith("Photosynthesis is the process") and len(res["content"]) <= 600
    (url,) = wiki["urls"]
    parts = urlsplit(url)
    q = {k: v[0] for k, v in parse_qs(parts.query).items()}
    assert parts.scheme == "https" and parts.hostname == "en.wikipedia.org" and parts.path == "/w/api.php"
    assert q["gsrsearch"] == "photosynthesis" and q["gsrlimit"] == "1" and q["maxlag"] == "5"
    assert q["explaintext"] == "1" and q["prop"] == "extracts|info|pageprops"
    assert wiki["headers"][0]["User-Agent"] == "Lumen/1.0 (self-hosted learning assistant)"  # nothing else
    assert set(wiki["headers"][0]) == {"User-Agent", "Accept"}
    assert info == [{"engine": "wikipedia", "host": "en.wikipedia.org", "results": 1}]
    assert trust.level(res["url"], rules) == "HIGH"


@pytest.mark.parametrize(
    ("query", "searched"),
    [
        ("បឹងទន្លេសាបជាអ្វី", "បឹងទន្លេសាប"),
        ("តើ ជ័យវរ្ម័នទី៧ ជានរណា?", "ជ័យវរ្ម័នទី៧"),
        ("អ្វីទៅជារស្មីសំយោគ", "រស្មីសំយោគ"),
        ("What is photosynthesis", "What is photosynthesis"),  # the English query is left to the search
    ],
)
def test_question_phrases_leave_the_article_search(rules, query, searched):
    assert wikipedia.search_text(query, rules) == searched


async def test_khmer_questions_ask_khmer_wikipedia(wiki, rules, clock):
    wiki["reply"] = lambda url: Fetched(
        url, 200, "application/json", "utf-8", _api([_page("រស្មីសំយោគ", "រស្មីសំយោគ " * 60, "km.wikipedia.org")])
    )
    (res,) = await wikipedia.lookup("រស្មីសំយោគ", rules)
    assert urlsplit(wiki["urls"][0]).hostname == "km.wikipedia.org" and res["url"].startswith("https://km.")


async def test_wikipedia_skips_disambiguation_and_stubs(wiki, rules, clock):
    pages = [_page("Mercury", pageprops={"disambiguation": ""}), _page("Stub", "Too short.")]
    wiki["reply"] = lambda url: Fetched(url, 200, "application/json", "utf-8", _api(pages))
    info: list = []
    assert await wikipedia.lookup("mercury", rules, info) == [] and info[0]["results"] == 0


async def test_wikipedia_403_is_source_unavailable_and_backs_off(wiki, rules, clock, caplog):
    wiki["reply"] = lambda url: Fetched(url, 403, "text/html", "utf-8", b"Forbidden")
    info: list = []
    with caplog.at_level(logging.WARNING, logger="app.web.wikipedia"):
        assert await wikipedia.lookup("photosynthesis", rules, info) == []
    assert info[0]["error"] == "HTTP 403" and info[0]["backoffSeconds"] == 900
    assert "Wikipedia refused the request (HTTP 403)" in caplog.text
    info = []
    assert await wikipedia.lookup("osmosis", rules, info) == [] and info[0]["skipped"] == "BACKED_OFF"
    assert len(wiki["urls"]) == 1  # not asked again while backed off


async def test_wikipedia_honours_retry_after_and_maxlag(wiki, rules, clock):
    wiki["reply"] = lambda url: Fetched(url, 429, "text/html", "utf-8", b"", "7200")
    info: list = []
    await wikipedia.lookup("photosynthesis", rules, info)
    assert info[0]["backoffSeconds"] == 7200
    engines.reset()
    wiki["reply"] = lambda url: Fetched(url, 200, "application/json", "utf-8", _api(error={"code": "maxlag"}), "5")
    info = []
    assert await wikipedia.lookup("photosynthesis", rules, info) == [] and info[0]["error"] == "maxlag"
    assert engines.why_not("wikipedia", rules) == "BACKED_OFF"


async def test_wikipedia_failures_never_raise(wiki, rules, clock):
    wiki["reply"] = url_safety.UrlBlocked("TIMEOUT")
    info: list = []
    assert await wikipedia.lookup("photosynthesis", rules, info) == [] and info[0]["error"] == "TIMEOUT"
    wiki["reply"] = lambda url: Fetched(url, 200, "application/json", "utf-8", b"not json")
    assert await wikipedia.lookup("osmosis", rules) == []


async def test_wikipedia_is_asked_one_request_at_a_time(wiki, rules, clock):
    await asyncio.gather(*(wikipedia.lookup(q, rules) for q in ("a b", "c d", "e f")))
    assert len(wiki["urls"]) == 3 and wiki["most"] == 1


async def test_wikipedia_comes_first_alongside_the_engine(sx, wiki, rules, clock):
    sx["answers"]["brave"] = [*_rows(4, "b"), {"url": "https://en.wikipedia.org/wiki/Photosynthesis", "title": "W"}]
    info: list = []
    found = await evidence.search_results("photosynthesis", 1, rules, lookup=True, info=info)
    assert found[0]["engine"] == "wikipedia" and found[0]["text"]
    assert [f["url"] for f in found].count("https://en.wikipedia.org/wiki/Photosynthesis") == 1
    assert [r["engine"] for r in info] == ["brave", "wikipedia"]


async def test_wikipedia_answers_when_the_engines_cannot(sx, wiki, rules, clock):
    sx["answers"]["brave"] = _refusing("too many requests")
    sx["answers"]["yandex"] = _refusing("Suspended: CAPTCHA")
    found = await evidence.search_results("photosynthesis", 1, rules, lookup=True)
    assert [f["engine"] for f in found] == ["wikipedia"]
    key = evidence._cache_key("photosynthesis", 1, rules, True)
    t, _ = evidence._SEARCH_CACHE[key]  # kept only for failureCacheSeconds: the engines are asked again soon
    ttl, fail_ttl = rules.harness["web"]["searchCacheSeconds"], rules.harness["web"]["failureCacheSeconds"]
    assert abs(asyncio.get_running_loop().time() - t - (ttl - fail_ttl)) < 5
    for name in ("mojeek", "mwmbl"):
        sx["answers"][name] = _refusing("Suspended: CAPTCHA")
    with pytest.raises(ServiceError):  # without the lookup the refusals stand
        await evidence.search_results("osmosis", 1, rules)


async def test_a_given_article_is_not_fetched_again(monkeypatch, rules):
    fetched: list = []
    given: list = []

    async def fetch(url, title, published, r):
        fetched.append(url)
        return []

    async def text_page(res, r):
        given.append(res["url"])
        return []

    async def embed(texts):
        return [[1.0, 0.0] for _ in texts]

    monkeypatch.setattr(evidence, "_fetch_page", fetch)
    monkeypatch.setattr(evidence, "_text_page", text_page)
    monkeypatch.setattr(evidence, "embed", embed)
    res = [{"url": "https://en.wikipedia.org/wiki/A", "title": "A", "content": "x", "text": "y"}, *_rows(1, "p")]
    await evidence.gather("a", res, rules, picked=True)
    assert given == ["https://en.wikipedia.org/wiki/A"] and fetched == ["https://p0.example.org/a"]


# ---------------------------------------------------------------- the turn records what served it


async def test_prepare_asks_wikipedia_for_what_questions_and_records_the_engines(live, web, monkeypatch):
    seen: list = []
    fake = evidence.search_results  # the `web` fixture's SearXNG

    async def search(query, safesearch, r, **kw):
        seen.append(kw.get("lookup"))
        kw["info"].append({"engine": "yandex", "results": 3})
        return await fake(query, safesearch, r)

    monkeypatch.setattr(evidence, "search_results", search)
    ctx = (await _events({**_req("What is photosynthesis?"), "disabledRules": ["quality.smart_search"]}))[-1][1][
        "context"
    ]
    assert seen == [True] and ctx["webEngines"] == [{"engine": "yandex", "results": 3}]
    ctx = (await _events(_req("What is the weather in Phnom Penh today?")))[-1][1]["context"]
    assert seen == [True, False] and ctx["webEngines"] == [{"engine": "yandex", "results": 3}]


# ---------------------------------------------------------------- the rules


def test_the_rules_name_the_measured_engines(rules):
    e = rules.harness["web"]["engines"]
    assert e["order"] == {"EN": ["brave", "yandex", "mojeek", "mwmbl"], "KM": ["brave", "yandex"]}
    assert e["perMinute"]["brave"] == 2 and e["perHour"]["brave"] == 60 and e["totalPerMinute"] == 12
    assert e["backoffMinutes"] == {"first": 15, "max": 120}


@pytest.mark.parametrize("key", ["wikipedia", "fetch"])
@pytest.mark.parametrize(
    "ua", ["Lumen/1.0 (contact: someone@example.org)", "Lumen/1.0 (+https://github.com/x/y)", "Lumen (lumen.dev)", ""]
)
def test_the_loader_rejects_a_user_agent_with_contact_details(tmp_path, ua, key):
    import shutil

    import yaml

    shutil.copytree(RULES_DIR, tmp_path / "rules")
    p = tmp_path / "rules" / "harness.yaml"
    data = yaml.safe_load(p.read_text())
    if key == "wikipedia":
        data["web"]["wikipedia"]["userAgent"] = ua
    else:
        data["web"]["fetchUserAgent"] = ua
    p.write_text(yaml.safe_dump(data, allow_unicode=True))
    with pytest.raises(RulesInvalid) as e:
        load_rules(tmp_path / "rules")
    where = "web.wikipedia.userAgent" if key == "wikipedia" else "web.fetchUserAgent"
    assert any(where in x for x in e.value.errors)


async def test_pages_are_fetched_with_the_plain_client_name(monkeypatch, rules):
    seen: list = []

    async def cached(url_hash, hours):
        return None

    async def safe_get(url, **kw):
        seen.append(kw["headers"])
        return Fetched(url, 404, "text/html", "utf-8", b"")

    monkeypatch.setattr(evidence, "_cached", cached)
    monkeypatch.setattr(evidence, "safe_get", safe_get)
    assert await evidence._fetch_page("https://example.org/a", "A", None, rules) == []
    assert seen[0]["User-Agent"] == "Lumen/1.0 (self-hosted learning assistant)"
    assert rules.harness["web"]["fetchUserAgent"] == rules.harness["web"]["wikipedia"]["userAgent"]
