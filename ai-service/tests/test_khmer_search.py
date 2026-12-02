# ruff: noqa: F811 — the fixtures imported from test_features / test_web_default / test_engines are used as parameters
"""A Khmer question is searched with its own text and its names survive the pivot; current-info questions get recent
pages and an honest first sentence when only old ones are left (rules/harness.yaml → language.khmerNames,
language.lossyPivot, web.engines.orderCurrent, web.freshness.timeRanges / staleLead). Fakes only: no NLLB, no
model, no network."""

from __future__ import annotations

from datetime import date

import pytest

from app.errors import ServiceError
from app.harness import khmer_names
from app.web import engines, evidence, trust, wikipedia
from tests.test_engines import _refusing, _rows, clock, sx  # noqa: F401
from tests.test_features import _events, _finalize, isolated, live, rembg_home, up  # noqa: F401
from tests.test_web_default import _req, web  # noqa: F401

TODAY = date(2026, 12, 2)

ANGKOR = "តើប្រាសាទអង្គរវត្តត្រូវបានសាងសង់នៅពេលណា?"  # When was Angkor Wat built?
# (Khmer question, a pivot that lost the name, the name that must come back)
QUESTIONS = [
    (ANGKOR, "When was the temple built?", "Angkor Wat"),
    ("តើស្តេចជ័យវរ្ម័នទី៧បានសាងសង់អ្វីខ្លះ?", "What did the king build?", "Jayavarman VII"),
    ("តើបឹងទន្លេសាបមានទំហំប៉ុន្មាន?", "How big is the lake?", "Tonle Sap"),
    ("តើប្រាសាទបាយ័នមានមុខប៉ុន្មាន?", "How many faces does the temple have?", "Bayon"),
    ("តើរាជធានីភ្នំពេញមានប្រជាជនប៉ុន្មាននាក់?", "How many people live in the capital?", "Phnom Penh"),
    ("តើប្រាសាទព្រះវិហារស្ថិតនៅខេត្តណា?", "Which province is the temple in?", "Preah Vihear Temple"),
]


# ---------------------------------------------------------------- names kept through the pivot


@pytest.mark.parametrize(("km", "pivot", "name"), QUESTIONS)
def test_a_name_the_pivot_dropped_comes_back(rules, km, pivot, name):
    fixed, added = khmer_names.restore(km, pivot, rules)
    assert added == [name] and fixed == f"{pivot[:-1]} ({name}){pivot[-1]}"  # inside the question mark


def test_a_name_the_pivot_kept_is_not_added_twice(rules):
    assert khmer_names.restore(ANGKOR, "When was Angkor Wat built?", rules) == ("When was Angkor Wat built?", [])
    assert khmer_names.restore(ANGKOR, "when was ANGKOR WAT built", rules)[1] == []  # any case


def test_names_longest_first_and_once(rules):
    assert khmer_names.names(ANGKOR, rules) == [("ប្រាសាទអង្គរវត្ត", ["Angkor Wat"])]  # not also "អង្គរ…"
    assert khmer_names.names("តើ ប្រាសាទ អង្គរ វត្ត ជាអ្វី", rules)[0][0] == "ប្រាសាទអង្គរវត្ត"  # spaces between words
    assert khmer_names.names("អង្គរវត្តនៅឯណា", rules) == [("អង្គរវត្ត", ["Angkor Wat"])]  # without ប្រាសាទ
    assert khmer_names.names("ជ័យវរ្ម័ន ទី ៧", rules) == [("ជ័យវរ្ម័នទី៧", ["Jayavarman VII"])]


def test_a_plain_word_that_is_also_a_name_is_left_alone(rules):
    assert khmer_names.names("តើព្រះវិហារគ្រិស្តសាសនាជាអ្វី?", rules) == []  # "church", not Preah Vihear


def test_a_text_with_no_known_name(rules):
    assert khmer_names.restore("តើរស្មីសំយោគជាអ្វី?", "What is photosynthesis?", rules) == (
        "What is photosynthesis?",
        [],
    )


# ---------------------------------------------------------------- a lossy pivot is never searched


def test_the_angkor_pivot_without_its_name_is_lossy(rules):
    assert khmer_names.lossy(ANGKOR, "When temple built", rules)  # what was searched on the live check
    assert not khmer_names.lossy(ANGKOR, "temple built Angkor Wat", rules)  # with the name back


@pytest.mark.parametrize(("km", "pivot", "name"), QUESTIONS)
def test_every_pivot_that_lost_its_name_is_lossy_and_the_fixed_one_is_not(rules, km, pivot, name):
    assert khmer_names.lossy(km, pivot, rules)
    assert not khmer_names.lossy(km, f"{pivot} {name}", rules)


def test_khmer_words_counts_content_words(rules):
    total, content = khmer_names.khmer_words(ANGKOR, rules)
    # the name ប្រាសាទអង្គរវត្ត counts once, then សាងសង់ (តើ ត្រូវបាន នៅ ពេលណា carry no topic)
    assert total == 6 and content == 2


# ---------------------------------------------------------------- the Khmer engines only


async def test_a_forced_khmer_language_never_picks_mojeek_or_mwmbl(sx, rules, clock):
    for i in range(4):
        await evidence.search_results(f"temple built angkor wat {i}", 1, rules, lang="KM")
    assert {c[0] for c in sx["calls"]} <= {"brave", "yandex"}


async def test_khmer_engines_backed_off_means_no_search_not_mojeek(sx, rules, clock):
    for name in ("brave", "yandex"):
        engines.note_refused(name, rules)
    with pytest.raises(ServiceError) as e:
        await evidence.search_results("temple built angkor wat", 1, rules, lang="KM")
    assert e.value.extra["reason"] == "ENGINES_REFUSING" and sx["calls"] == []


def test_a_forced_language_has_its_own_cache_key(rules):
    k = evidence._cache_key
    assert k("angkor wat", 1, rules) != k("angkor wat", 1, rules, scope="KM")
    assert k("angkor wat", 1, rules) == k("angkor wat", 1, rules, scope="")  # unchanged for plain searches


# ---------------------------------------------------------------- the plan: Khmer text first, pivot second


async def test_search_plan_merges_the_lists_in_turn(monkeypatch, rules):
    lists = {"km": _rows(3, "k"), "en": _rows(2, "e") + _rows(1, "k")}  # the last one repeats k0

    async def search(query, safesearch, r, **kw):
        kw["info"].append({"engine": "brave", "results": 3})
        return [dict(x) for x in lists[query]]

    monkeypatch.setattr(evidence, "search_results", search)
    info: list = []
    got = await evidence.search_plan([{"query": "km"}, {"query": "en"}], 1, rules, info=info)
    assert [x["title"] for x in got] == ["k0", "e0", "k1", "e1", "k2"]
    assert [row["query"] for row in info] == ["km", "en"]


async def test_search_plan_keeps_what_one_query_found_when_the_other_failed(monkeypatch, rules):
    async def search(query, safesearch, r, **kw):
        if query == "km":
            raise _refusing("Suspended: too many requests")
        return _rows(2, "e")

    monkeypatch.setattr(evidence, "search_results", search)
    got = await evidence.search_plan([{"query": "km"}, {"query": "en"}], 1, rules)
    assert [x["title"] for x in got] == ["e0", "e1"]


async def test_search_plan_raises_when_every_query_failed(monkeypatch, rules):
    async def search(query, safesearch, r, **kw):
        raise _refusing("timeout")

    monkeypatch.setattr(evidence, "search_results", search)
    with pytest.raises(ServiceError):
        await evidence.search_plan([{"query": "km"}, {"query": "en"}], 1, rules)


async def test_wikipedia_is_asked_with_the_given_name(sx, rules, clock, monkeypatch):
    asked: list = []

    async def lookup(query, r, info=None):
        asked.append(query)
        return []

    monkeypatch.setattr(wikipedia, "lookup", lookup)
    await evidence.search_results("តើប្រាសាទបាយ័នមានមុខប៉ុន្មាន?", 1, rules, lookup="បាយ័ន")
    await evidence.search_results("what is photosynthesis", 1, rules, lookup=True)
    assert asked == ["បាយ័ន", "what is photosynthesis"]


def test_a_khmer_question_asks_khmer_wikipedia_whatever_its_form(rules):
    assert wikipedia.wanted(ANGKOR, [], rules)  # "when was … built" has no what / who pattern
    assert not wikipedia.wanted(ANGKOR, ["CURRENT_INFO"], rules)
    assert not wikipedia.wanted("When was the temple built?", [], rules)  # English keeps the patterns


def _pivot(monkeypatch, english: str) -> None:
    from app.models import translator

    async def fake(text, src, tgt):
        return english

    monkeypatch.setattr(translator, "available", lambda: True)
    monkeypatch.setattr(translator, "translate_markdown", fake)


@pytest.mark.parametrize(("km", "pivot", "name"), QUESTIONS)
async def test_prepare_searches_the_khmer_text_and_the_fixed_pivot_on_khmer_engines(
    live, web, monkeypatch, rules, km, pivot, name
):
    _pivot(monkeypatch, pivot)
    plans: list = []
    fake = evidence.search_results  # the `web` fixture's SearXNG

    async def plan(steps, safesearch, r, **kw):
        plans.append(steps)
        return await fake(steps[0]["query"], safesearch, r)

    monkeypatch.setattr(evidence, "search_plan", plan)
    ctx = (await _events(_req(km)))[-1][1]["context"]
    (steps,) = plans
    km_name = khmer_names.names(km, rules)[0][0]
    # first, with km.wikipedia asked for the name itself
    assert steps[0] == {"query": " ".join(km.split()), "lookup": km_name, "lang": "KM"}
    assert ctx["pivotNamesAdded"] == [name] and name in ctx["modelInput"]
    if len(steps) > 1:  # the pivot only as a second query, never on mojeek / mwmbl
        assert steps[1]["lang"] == "KM" and name.split()[0] in steps[1]["query"] and steps[1]["lookup"] == name
    assert ctx["webQueries"] == [s["query"] for s in steps]


async def test_prepare_never_searches_a_lossy_pivot(live, web, monkeypatch):
    chhmar = "តើប្រាសាទបន្ទាយឆ្មារត្រូវបានសាងសង់នៅពេលណា?"  # Banteay Chhmar: a name the list does not know
    _pivot(monkeypatch, "When was the temple built?")
    plans: list = []
    fake = evidence.search_results

    async def plan(steps, safesearch, r, **kw):
        plans.append(steps)
        return await fake(steps[0]["query"], safesearch, r)

    monkeypatch.setattr(evidence, "search_plan", plan)
    ctx = (await _events(_req(chhmar)))[-1][1]["context"]
    assert [s["query"] for s in plans[0]] == [" ".join(chhmar.split())] and ctx["webPivotLossy"] is True


async def test_an_english_question_keeps_one_query(live, web, monkeypatch):
    plans: list = []
    fake = evidence.search_results

    async def plan(steps, safesearch, r, **kw):
        plans.append(steps)
        return await fake(steps[0]["query"], safesearch, r)

    monkeypatch.setattr(evidence, "search_plan", plan)
    ctx = (await _events(_req("When was Angkor Wat built?")))[-1][1]["context"]
    assert len(plans[0]) == 1 and "lang" not in plans[0][0] and "webQueries" not in ctx


# ---------------------------------------------------------------- current info: recent pages first


async def test_current_info_uses_the_dated_engines_and_a_month_first(monkeypatch, rules, clock):
    calls: list = []

    async def search(query, safesearch, limit, wait_seconds=10.0, engines=None, time_range=None):
        calls.append((engines[0], time_range))
        return _rows(5, engines[0])

    from app.web import searxng

    monkeypatch.setattr(searxng, "search", search)
    monkeypatch.setitem(rules.harness["web"], "minSecondsBetweenSearches", 0)
    for i in range(3):
        await evidence.search_results(f"latest news about asean {i}", 1, rules, current=True)
    assert calls == [("brave", "month"), ("yandex", "month"), ("brave", "month")]


async def test_current_info_widens_to_a_year_when_a_month_finds_nothing(monkeypatch, rules, clock):
    calls: list = []

    async def search(query, safesearch, limit, wait_seconds=10.0, engines=None, time_range=None):
        calls.append((engines[0], time_range))
        return [] if time_range == "month" else _rows(5, engines[0])

    from app.web import searxng

    monkeypatch.setattr(searxng, "search", search)
    monkeypatch.setitem(rules.harness["web"], "minSecondsBetweenSearches", 0)
    info: list = []
    got = await evidence.search_results("latest news about asean", 1, rules, current=True, info=info)
    assert len(got) == 5 and [c[1] for c in calls] == ["month", "month", "year"]
    assert {row.get("timeRange") for row in info} == {"month", "year"}


async def test_a_plain_question_sends_no_time_range(sx, rules, clock):
    await evidence.search_results("what is photosynthesis", 1, rules)  # the fake takes no time_range at all
    assert len(sx["calls"]) == 1


def test_old_results_are_dropped_while_newer_ones_exist(rules):
    old = {"url": "https://a.example.org/x", "title": "old", "publishedDate": "2018-03-01"}
    new = {"url": "https://b.example.org/x", "title": "new", "publishedDate": "2026-11-20"}
    undated = {"url": "https://c.example.org/x", "title": "undated"}
    assert [x["title"] for x in trust.drop_stale([old, new, undated], TODAY, rules)] == ["new", "undated"]
    assert trust.drop_stale([old, undated], TODAY, rules) == [old, undated]  # nothing newer: kept (and the lead)


# ---------------------------------------------------------------- the answer says its sources are old


def test_the_stale_note_tells_the_model_to_say_it_first(rules):
    note = trust.stale_note(2018, rules)
    assert "Begin the answer by saying that you could not find recent information" in note and "2018" in note


def test_stale_lead_only_when_the_first_sentence_lacks_the_year(rules):
    assert trust.stale_lead("ASEAN leaders met in Singapore [1]. In 2018 …", 2018, rules)["EN"].startswith(
        "I could not find recent information"
    )
    assert trust.stale_lead("The newest source is from 2018: leaders met [1].", 2018, rules) is None


def _web_ctx(**extra):
    src = {"n": 1, "kind": "WEB", "url": "https://s1.example.org", "trust": "HIGH", "text": "Leaders met in Singapore."}
    return {"pipeline": "WEB", "staleYear": 2018, "sources": [src], **extra}


def test_finalize_puts_the_lead_first_and_keeps_the_offsets(rules):
    res = _finalize("Leaders met in Singapore [1].", "EN", _web_ctx())
    lead = "I could not find recent information; the newest source I found is from 2018."
    assert res["content"].startswith(f"{lead}\n\nLeaders met in Singapore [1].")
    for s in res["grounding"]["sentences"]:
        assert res["content"][s["start"] : s["end"]].startswith("Leaders met")


def test_finalize_adds_no_lead_when_the_model_said_it(rules):
    res = _finalize("I found nothing recent; the newest source is from 2018 [1].", "EN", _web_ctx())
    assert not res["content"].startswith("I could not find")


def test_finalize_no_lead_for_fresh_sources_or_chat(rules):
    assert not _finalize("Leaders met [1].", "EN", _web_ctx(staleYear=None))["content"].startswith("I could not")
    assert not _finalize("Leaders met.", "EN", _web_ctx(pipeline="CHAT"))["content"].startswith("I could not")


def test_finalize_khmer_answer_gets_the_khmer_lead(monkeypatch, rules):
    from app.harness import finalize as fin

    async def to_khmer(*_a, **_k):
        return "មេដឹកនាំបានជួបគ្នានៅសិង្ហបុរី [1]។"

    monkeypatch.setattr(fin, "_to_khmer", to_khmer)
    res = _finalize("Leaders met in Singapore [1].", "KM", _web_ctx())
    assert res["content"].startswith("ខ្ញុំរកមិនឃើញព័ត៌មានថ្មីៗទេ។ ប្រភពថ្មីបំផុតដែលខ្ញុំរកឃើញគឺពីឆ្នាំ 2018។\n\nមេដឹកនាំ")
    assert res["originalContent"].startswith("I could not find recent information")
