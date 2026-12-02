"""Search-engine redirect links (app/web/redirects.py): unwrapped to the real page, or the result is dropped; applied
at result intake (searxng.search), in page picking and on reads of the 24 h search cache. Recorded link forms."""

from __future__ import annotations

import base64

import pytest

from app.web import evidence, searxng
from app.web.redirects import unwrap

# recorded from the local SearXNG (Brave engine) on 2026-12-02, and as stored in old answers
BRAVE_RAW = (
    "http:///go/v1/AYV3ZfNdFJCoaw-kLAHj9SW0UDMDFee2fvS_bbwQgLQnP0nDXHoQVclYBCERm65Usth-xpEUsHUg1CLya7pucG9ACTIZELmV"
    "PpNbcFuYNJEwnC0MAb4Um5PGcmPJmIwXGBwDRI_XuLLsUFsTwo"
)
BRAVE_STORED = "https://search.brave.com/go/v1/AWYepZxYQtKAaw6HpAFesCqZ1rN0rJ8"
TARGET = "https://www.ovhcloud.com/en/learn/what-is-photosynthesis/?a=1&b=2"
BING_U = "a1" + base64.urlsafe_b64encode(TARGET.encode()).decode().rstrip("=")


@pytest.mark.parametrize(
    ("url", "want"),
    [
        (BRAVE_RAW, None),
        (BRAVE_STORED, None),
        ("https://search.brave.com/go/v1/x?y=1", None),
        ("https://www.google.com/url?q=" + "https%3A%2F%2Fwww.ovhcloud.com%2Fen%2F&sa=U&ved=0", "https://www.ovhcloud.com/en/"),
        ("https://www.google.co.uk/url?sa=t&url=https://example.org/a", "https://example.org/a"),
        ("https://www.google.com/url?sa=t", None),
        (f"https://www.bing.com/ck/a?!&&p=abc&ptn=3&u={BING_U}&ntb=1", TARGET),
        ("https://www.bing.com/ck/a?!&&p=abc&u=zz!!", None),
        ("https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fpage%3Fx%3D1&rut=abc", "https://example.org/page?x=1"),
        ("//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2F", "https://example.org/"),
        ("https://yandex.ru/clck/jsredir?from=yandex.ru&text=x", None),
        ("https://www.google.com/url?q=https%3A%2F%2Fduckduckgo.com%2Fl%2F%3Fuddg%3Dhttps%253A%252F%252Fa.org%252F", "https://a.org/"),
        ("https://www.google.com/url?q=javascript:alert(1)", None),
        # direct links (Yandex, Mojeek, Mwmbl, Wikipedia as recorded) stay as they are
        ("https://education.nationalgeographic.org/resource/photosynthesis/", "https://education.nationalgeographic.org/resource/photosynthesis/"),
        ("http://kottke.org/tag/photosynthesis", "http://kottke.org/tag/photosynthesis"),
        ("https://en.wikipedia.org/wiki/Photosynthesis", "https://en.wikipedia.org/wiki/Photosynthesis"),
        ("https://www.google.com/search?q=x", "https://www.google.com/search?q=x"),  # not a redirect page
        ("http:///nothing", None),
        ("", None),
    ],
)  # fmt: skip
def test_unwrap(url, want):
    assert unwrap(url) == want


async def test_search_unwraps_and_drops(monkeypatch):
    body = {
        "results": [
            {"url": BRAVE_RAW, "engine": "brave", "title": "Photosynthesis", "content": "x" * 80},
            {"url": f"https://www.bing.com/ck/a?u={BING_U}", "engine": "bing", "title": "OVH", "content": "y"},
            {"url": "https://en.wikipedia.org/wiki/Photosynthesis", "engine": "mojeek", "title": "W", "content": "z"},
        ]
    }

    class Resp:
        def raise_for_status(self):
            return None

        def json(self):
            return body

    class Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return None

        async def get(self, *a, **k):
            return Resp()

    monkeypatch.setattr(searxng.httpx, "AsyncClient", Client)
    found = await searxng.search("photosynthesis", 1, 10)
    assert [f["url"] for f in found] == [TARGET, "https://en.wikipedia.org/wiki/Photosynthesis"]
    assert not any(f.get("snippetOnly") for f in found)


def test_picking_never_keeps_a_redirect(rules):
    results = [
        {"url": BRAVE_STORED, "title": "Brave", "content": "a"},
        {"url": "https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fp", "title": "Ex", "content": "b"},
    ]
    assert [p["url"] for p in evidence.pick_pages(results, rules)] == ["https://example.org/p"]


def test_old_cache_entries_are_unwrapped_on_read():
    key = ("photosynthesis-redirect-test", 1, False)
    old = [
        {"url": BRAVE_STORED, "title": "Brave", "content": "a", "snippetOnly": True, "engine": "brave"},
        {"url": "https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fp", "title": "Ex", "content": "b"},
        {"url": "https://en.wikipedia.org/wiki/Photosynthesis", "title": "W", "content": "c"},
    ]
    evidence._cache_put(key, old, 1000.0, 60.0)
    try:
        hit = evidence._cache_get(key, 1001.0, 60.0, 30.0)
    finally:
        evidence._SEARCH_CACHE.pop(key, None)
    assert [x["url"] for x in hit] == ["https://example.org/p", "https://en.wikipedia.org/wiki/Photosynthesis"]
