# ruff: noqa: F811 — the fixtures imported from test_features / test_web_default are used as parameters
"""Source trust and freshness (rules/harness.yaml → web.trust, web.freshness; app/web/trust.py). Fakes only."""

from __future__ import annotations

import dataclasses
from datetime import date

import pytest

from app.web import evidence, trust
from tests.test_features import _events, _finalize, isolated, live, rembg_home, up  # noqa: F401
from tests.test_web_default import _chunk, _req, web  # noqa: F401

TODAY = date(2026, 11, 18)


@pytest.mark.parametrize(
    ("url", "want"),
    [
        ("https://en.wikipedia.org/wiki/Canberra", "HIGH"),
        ("https://km.wikipedia.org/wiki/x", "HIGH"),  # a subdomain of a listed domain
        ("https://data.gov/x", "HIGH"),  # a suffix
        ("https://www.moeys.gov.kh/x", "HIGH"),
        ("https://travel.state.gov/x", "HIGH"),  # a HIGH suffix wins over the word "travel"
        ("https://www.reuters.com/world", "GOOD"),
        ("https://shop.bbc.co.uk/x", "GOOD"),  # a GOOD domain wins over the word "shop"
        ("https://www.phnompenhpost.com/x", "GOOD"),
        ("https://www.booking.com/hotel/kh", "LOW"),
        ("https://bali-hotels.com/x", "LOW"),  # a "-" part of a label
        ("https://hotels.example.org/x", "LOW"),  # a whole label, plural
        ("https://angkorhotels.com/x", "NEUTRAL"),  # inside a word: not a clear part
        ("https://hotelier.org/x", "NEUTRAL"),
        ("https://www.pinterest.com/pin/1", "BLOCK"),
        ("https://xxx-videos.net/x", "BLOCK"),
        ("https://casino.example.com/x", "BLOCK"),
        ("https://sex-ed.example.org/x", "NEUTRAL"),  # "sex" is not a block word: sex education stays readable
        ("https://example.org/x", "NEUTRAL"),
        ("not a url", "NEUTRAL"),
    ],
)
def test_trust_level(rules, url, want):
    assert trust.level(url, rules) == want


@pytest.mark.parametrize(
    ("published", "want"),
    [
        ("2026-11-08", 1.0),  # within 30 days
        ("2026-11-08T09:00:00+00:00", 1.0),
        ("2027-01-01", 1.0),  # a date in the future counts as today
        ("2025-11-18", 0.0),  # 365 days
        ("2020-01-01", 0.0),
        (None, -0.1),  # undated
        ("no date here", -0.1),
    ],
)
def test_freshness(rules, published, want):
    assert trust.freshness(published, TODAY, rules) == want


def test_freshness_falls_linearly(rules):
    mid = trust.freshness("2026-05-21", TODAY, rules)  # 181 days: between 30 and 365
    assert 0.0 < mid < 1.0 and abs(mid - (1 - (181 - 30) / 335)) < 1e-3


def test_pages_are_ordered_by_rank_and_trust(rules):
    res = [
        {"url": "https://blog-one.example.org/a", "title": "1"},
        {"url": "https://www.pinterest.com/pin/1", "title": "2"},
        {"url": "https://en.wikipedia.org/wiki/A", "title": "3"},
        {"url": "https://www.booking.com/a", "title": "4"},
    ]
    urls = [p["url"] for p in evidence.pick_pages(res, rules)]
    # block-list page never read; the LOW booking page not while 2 others are there (trust.dropLowWhenOthers 2)
    assert urls == [res[2]["url"], res[0]["url"]]


def test_current_info_questions_prefer_fresh_pages(rules):
    res = [
        {"url": "https://a.example.org/x", "title": "old", "publishedDate": "2019-01-01"},
        {"url": "https://b.example.org/x", "title": "new", "publishedDate": "2026-11-10"},
    ]
    assert [p["title"] for p in evidence.pick_pages(res, rules)] == ["old", "new"]  # rank alone
    # a current-info question: the page older than staleDays is dropped while a newer dated page is there
    assert [p["title"] for p in evidence.pick_pages(res, rules, current=True, today=TODAY)] == ["new"]


def test_chunk_rerank_only_above_the_floor(rules):
    assert trust.rerank_score(0.2, "HIGH", 1.0, rules) == 0.2
    assert trust.rerank_score(0.5, "HIGH", 1.0, rules) == pytest.approx(0.5 + 0.08 * 0.6 + 0.05)
    assert trust.rerank_score(0.5, "LOW", 0.0, rules) == pytest.approx(0.5 - 0.08 * 0.5)


def _c(published):
    return dataclasses.replace(_chunk("https://x.example.org/a", 0, 0.9), published_at=published)


def test_stale_year(rules):
    assert trust.stale_year([_c("2023-04-01"), _c("2021-01-01"), _c(None)], TODAY, rules) == 2023
    assert trust.stale_year([_c("2023-04-01"), _c("2026-11-01")], TODAY, rules) is None  # one is fresh
    assert trust.stale_year([_c(None)], TODAY, rules) is None  # no year to name


# ---------------------------------------------------------------- lines for the reader


def _src(n, level):
    return {"n": n, "kind": "WEB", "url": f"https://s{n}.example.org", "trust": level, "text": "x"}


def test_figures_line_when_a_number_has_no_year(rules):
    ctx = {"staleYear": 2023, "sources": [_src(1, "HIGH")]}
    lines = trust.reader_lines("Cambodia has about 17 million people [1].", ctx, rules)
    assert lines == ["_(Figures from sources dated 2023.)_\n\n_(តួលេខពីប្រភពដែលចុះកាលបរិច្ឆេទឆ្នាំ 2023។)_"]
    assert trust.reader_lines("In 2023 Cambodia had about 17 million people [1].", ctx, rules) == []
    assert trust.reader_lines("Cambodia is in Southeast Asia [1].", ctx, rules) == []  # only the [1]: no figure


def test_caution_when_the_cited_sources_are_not_trusted(rules):
    sources = [_src(1, "NEUTRAL"), _src(2, "HIGH"), _src(3, "LOW")]
    caution = trust._line(rules.harness["web"]["trust"]["caution"])
    assert trust.reader_lines("A fact [1][3].", {"sources": sources}, rules) == [caution]
    assert trust.reader_lines("A fact [1][2].", {"sources": sources}, rules) == []  # one HIGH source cited
    assert trust.reader_lines("No citation.", {"sources": sources}, rules) == []  # all sources: one is HIGH
    assert trust.reader_lines(f"A fact [1].\n\n{caution}", {"sources": sources}, rules) == []  # never doubled
    assert trust.reader_lines("A fact [1].", {"sources": [{"n": 1, "url": "u"}]}, rules) == []  # no level: no line


def test_lines_are_stripped_from_history_and_titles(rules, monkeypatch):
    from app import state
    from app.harness.history import clean_assistant

    monkeypatch.setattr(state, "_rules", rules)
    ctx = {"staleYear": 2022, "sources": [_src(1, "LOW")]}
    answer = "About 17 million people [1]."
    full = answer + "".join(f"\n\n{x}" for x in trust.reader_lines(answer, ctx, rules))
    assert "Figures from" in full and "check important facts" in full
    assert clean_assistant(full) == "About 17 million people."


def test_finalize_adds_the_lines_to_completed_web_answers(rules):
    src = dict(_src(1, "NEUTRAL"), text="It has 17 million people.")
    ctx = {"pipeline": "WEB", "staleYear": 2022, "sources": [src]}
    res = _finalize("It has 17 million people [1].", "EN", ctx)
    assert res["content"].count("Figures from sources dated 2022") == 1 and "check important facts" in res["content"]
    assert res["content"].startswith("I could not find recent information; the newest source I found is from 2022.")
    off = _finalize("It has 17 million people [1].", "EN", {**ctx, "rulesOff": ["quality.fallback_notes"]})
    assert "Figures from" not in off["content"] and "check important facts" not in off["content"]
    chat = _finalize("It has 17 million people.", "EN", {**ctx, "pipeline": "CHAT"})
    assert "Figures from" not in chat["content"]


async def test_prepare_marks_trust_and_names_the_year_of_old_sources(live, web):
    a, b = "https://en.wikipedia.org/wiki/A", "https://blog.example.org/b"
    web["results"] = [{"url": b, "title": "B"}, {"url": a, "title": "A"}]
    web["pages"] = {
        a: [dataclasses.replace(_chunk(a, 0, 0.9), published_at="2023-03-01")],
        b: [dataclasses.replace(_chunk(b, 0, 0.9), published_at="2022-06-01")],
    }
    req = _req("What is the population of Cambodia today?")
    req["user"]["now"] = "2026-11-18T03:00:00Z"
    events = await _events(req)
    data = events[-1][1]
    ctx = data["context"]
    assert {s["url"]: s["trust"] for s in ctx["sources"]} == {a: "HIGH", b: "NEUTRAL"}
    assert ctx["sources"][0]["url"] == a  # same similarity: the HIGH source comes first
    assert ctx["metrics"]["sourceTrust"] == ["HIGH", "NEUTRAL"]
    assert ctx["staleYear"] == 2023
    prompt = "\n".join(m["content"] for m in data["messages"])
    assert "No recent source was found: the newest is from 2023. Begin the answer by saying" in prompt
    assert "HIGH" not in prompt and "NEUTRAL" not in prompt  # the model never sees the level
