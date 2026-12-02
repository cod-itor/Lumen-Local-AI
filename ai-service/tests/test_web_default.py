# ruff: noqa: F811 — the fixtures imported from test_features are used as parameters
"""Web search by default (ticket web-search-default) and the live-view status events (ticket web-search-animation)."""

from __future__ import annotations

import asyncio

import pytest

from app import features
from app.errors import ServiceError
from app.web import evidence
from app.web.evidence import WebChunk
from tests.test_features import _events, _finalize, _message, isolated, live, rembg_home, up  # noqa: F401

QUESTION = "What are the Independence Monument opening hours today?"  # a search signal: "today", "opening hours"
EARLIER = [
    {"role": "user", "content": "Who designed the Independence Monument?"},
    {"role": "assistant", "content": "Vann Molyvann designed it in 1958."},
]
WORDS = "The monument was designed by Vann Molyvann and finished in 1962 in Phnom Penh. "


def _results(n: int = 4, title: str = "Page") -> list[dict]:
    return [{"url": f"https://site{i}.example.org/a", "title": f"{title} {i}"} for i in range(n)]


def _chunk(url: str, i: int, sim_axis: float, text: str = WORDS * 13, flagged: bool = False) -> WebChunk:
    site = evidence.site_of(url)
    return WebChunk(f"{site}-{i}", url, f"Title {site}", site, None, text, flagged, [sim_axis, 1.0 - sim_axis])


@pytest.fixture
def web(monkeypatch):
    """A fake SearXNG + page fetcher + embedder. Returns a dict to steer it and record calls."""
    state: dict = {"results": _results(), "pages": {}, "searched": 0, "search_error": None, "fetch_error": None}

    async def search(query, safesearch, r, **_):
        state["searched"] += 1
        state["query"] = query
        if state["search_error"]:
            raise state["search_error"]
        return list(state["results"])

    async def fetch(url, title, published, r):
        await asyncio.sleep(0)
        if state["fetch_error"]:
            raise state["fetch_error"]
        if url in state["pages"]:
            return state["pages"][url]
        return [_chunk(url, k, 0.9 - k * 0.1) for k in range(3)]

    async def embed(texts):
        return [[1.0, 0.0] for _ in texts]

    monkeypatch.setattr(evidence, "search_results", search)
    monkeypatch.setattr(evidence, "_fetch_page", fetch)
    monkeypatch.setattr(evidence, "embed", embed)
    from app.models import translator

    monkeypatch.setattr(translator, "available", lambda: False)  # never load NLLB in these tests
    return state


def _req(content: str, history: list | None = None, profile: dict | None = None, kind: str = "HOST") -> dict:
    req = _message(content=content, web=True)
    req["history"] = history or []
    if profile is not None:
        req["provider"] = {"kind": kind, "profile": profile}
    return req


def _last(events):
    name, data = events[-1]
    assert name == "prepared", events[-1]
    return data["context"]


def _statuses(events) -> list[dict]:
    return [d for n, d in events if n == "status"]


# ---------------------------------------------------------------- routing: skip kinds and the unsure case


@pytest.mark.parametrize(
    ("content", "history"),
    [
        ("hi", None),  # GREETING
        ("Thank you!", None),
        ("Draw a picture of a cat on a sofa", None),  # IMAGE_REQUEST
        ("Teach me photosynthesis", None),  # LEARNING_REQUEST
        ("What is 15 * 4?", None),  # MATH with a calculator result
        ("What day is it today?", None),  # DATETIME about now
        ("How many days until 25 December 2026?", None),  # DATETIME the tool computed
        ("make it shorter", EARLIER),  # follow-ups that only change the earlier answer
        ("rewrite it in simpler words", EARLIER),
        ("as a table", EARLIER),
        ("in 3 bullet points please", EARLIER),
        ("answer in Khmer", EARLIER),
        ("translate that into Khmer", EARLIER),
        ("ជាភាសាខ្មែរ", EARLIER),
        # No signal and no knowledge question (web search on every message got the app suspended by the engines).
        ("solve 2x+3=7 and explain each step", None),  # a calculation with a request about its own working
        ("what is 125 / 5? show your working", None),
        ("make it shorter", None),
        ("explain again simpler, i dont get it", EARLIER),
        ("who are you", None),
        ("should i study at night or in the morning", None),
        ("thx", EARLIER),
    ],
)
async def test_questions_that_need_no_search_skip_it(live, web, content, history):
    events = await _events(_req(content, history))
    if events[-1][0] == "answer":  # "answer in Khmer" on an earlier answer: translated by code (owner, 2026-12-02)
        # a bare calculation or date question: the tool result written by code, no model call (owner, 2026-12-02)
        # "who are you": the fixed identity answer by code (owner QA 2026-12-02)
        ctx_a = events[-1][1]["context"]
        assert (
            content in ("answer in Khmer", "translate that into Khmer", "ជាភាសាខ្មែរ")
            or (ctx_a.get("toolAnswer") and ctx_a["webOutcome"] == "SKIPPED")
            or ctx_a.get("identityAnswer")
        )
    else:
        ctx = _last(events)
        assert ctx["webOutcome"] == "SKIPPED" and ctx["pipeline"] == "CHAT"
    assert web["searched"] == 0 and all("web" not in s for s in _statuses(events))
    assert all(s["stage"] not in ("SEARCHING", "READING") for s in _statuses(events))


@pytest.mark.parametrize(
    ("content", "history"),
    [
        (QUESTION, None),  # time and opening hours
        ("What is the latest news about ASEAN?", None),  # CURRENT_INFO
        ("Hi, any news today?", None),  # greeting words with a signal: searched
        ("What is 15 * 4 and what is the gold price today?", None),  # a second question with a signal
        ("What is 15 * 4? What is the weather in Phnom Penh?", None),
        ("who is the prime minister of cambodia now", None),
        # knowledge questions: searched so the answer rests on sources, not on the model's memory
        ("Who designed the Independence Monument?", None),
        ("What is 15 * 4 and who wrote Hamlet?", None),  # a second question about a named work
        ("Messi", None),  # a bare proper name is a lookup
        ("what is angkor wat", None),
        ("How many days until Khmer New Year?", None),
        ("summarize the history of Angkor Wat", EARLIER),
        ("តើអង្គរវត្តជាអ្វី", None),
        ("jg som pnyol pi angkor wat", None),
        ("search the web for the history of Angkor Wat", EARLIER),  # an explicit request
        ("check the web", EARLIER),  # searches the earlier question
    ],
)
async def test_questions_with_a_search_signal_search(live, web, content, history):
    ctx = _last(await _events(_req(content, history)))
    assert web["searched"] == 1
    assert ctx["webOutcome"] == "SEARCHED" and ctx["pipeline"] == "WEB" and ctx["sources"]


async def test_approved_query_is_never_skipped(live, web):
    req = _req("hi")
    req["input"]["approvedQuery"] = "Independence Monument designer"
    ctx = _last(await _events(req))
    assert web["searched"] == 1 and ctx["webOutcome"] == "SEARCHED"


async def test_no_web_request_reports_no_outcome(live, web):
    ctx = _last(await _events(_message(content=QUESTION)))
    assert "webOutcome" not in ctx and web["searched"] == 0


async def test_model_test_cases_send_nothing_new(live, web, rules):
    case = next(c for c in rules.suites["core"].cases if c.raw.get("pipeline") != "RAG" and c.task == "MESSAGE")
    req = {**_message(), "task": "EVAL_CASE", "taskInput": {"suite": "core", "caseId": case.id}}
    events = await _events(req)
    assert "webOutcome" not in events[-1][1]["context"]
    assert all("web" not in s for s in _statuses(events))


# ---------------------------------------------------------------- fallback to a chat answer


async def test_no_results_answers_as_chat(live, web):
    web["results"] = []
    events = await _events(_req(QUESTION))
    ctx = _last(events)
    assert ctx["webOutcome"] == "NO_RESULTS" and ctx["pipeline"] == "CHAT" and ctx["sources"] == []
    assert ctx["mode"].startswith("chat@") and not any(n == "sources" for n, _ in events)
    assert not any(n == "abstained" for n, _ in events)


async def test_every_page_filtered_answers_as_chat(live, web):
    web["pages"] = {r["url"]: [] for r in web["results"]}  # too short, wrong type, failed: nothing read
    events = await _events(_req(QUESTION))
    assert _last(events)["webOutcome"] == "NO_RESULTS"
    pages = [s["web"]["page"] for s in _statuses(events) if "page" in s.get("web", {})]
    assert {p["state"] for p in pages} == {"OPENING", "SKIPPED"}


async def test_injection_only_pages_answer_as_chat(live, web):
    web["pages"] = {r["url"]: [_chunk(r["url"], 0, 0.9, flagged=True)] for r in web["results"]}
    ctx = _last(await _events(_req(QUESTION)))
    assert ctx["webOutcome"] == "NO_RESULTS" and ctx["webSkipped"] == len(web["results"])


async def test_search_service_failing_mid_turn_answers_as_chat(live, web):
    web["search_error"] = ServiceError("WEB_UNAVAILABLE", "down", 503, {"retryable": True})
    ctx = _last(await _events(_req(QUESTION)))
    assert ctx["webOutcome"] == "UNAVAILABLE" and ctx["pipeline"] == "CHAT"


async def test_embeddings_failing_mid_turn_answer_as_chat(live, web):
    web["fetch_error"] = ServiceError("EMBED_FAILED", "Is Ollama running?", 503, {"retryable": True})
    ctx = _last(await _events(_req(QUESTION)))
    assert ctx["webOutcome"] == "UNAVAILABLE" and ctx["pipeline"] == "CHAT"


async def test_not_installed_web_search_is_still_refused(live, web, tmp_path):
    live["s"] = live["s"].model_copy(update={"feature_web_search": False})
    with pytest.raises(ServiceError) as e:
        await _events(_req(QUESTION))
    assert e.value.code == "FEATURE_UNAVAILABLE"
    assert e.value.extra["details"] == {"feature": "webSearch", "reason": "notInstalled"}


async def test_fallback_swaps_the_current_info_note(live, web, rules):
    web["results"] = []
    data = (await _events(_req("What is the latest news about ASEAN?")))[-1][1]
    ctx, user = data["context"], data["messages"][-1]["content"]
    notes = rules.harness["router"]["notes"]
    assert notes["web_no_results"] in user and notes["current_info"] not in user
    assert all(s["type"] != "TURN_ON_WEB_SEARCH" for s in ctx["routing"]["suggestions"])


async def test_not_running_at_the_check_uses_the_fallback_note_too(live, web, rules):
    live["probe"] = up(searxng_up=False)
    data = (await _events(_req("What is the latest news about ASEAN?")))[-1][1]
    assert rules.harness["router"]["notes"]["web_unavailable"] in data["messages"][-1]["content"]
    assert data["context"]["webOutcome"] == "UNAVAILABLE" and web["searched"] == 0


async def test_a_skipped_question_with_search_down_has_no_note(live, web):
    live["probe"] = up(searxng_up=False)
    assert _last(await _events(_req("hi")))["webOutcome"] == "SKIPPED"


# ---------------------------------------------------------------- the note


@pytest.mark.parametrize("outcome", ["NO_RESULTS", "UNAVAILABLE"])
def test_note_is_added_for_answers_without_sources(outcome):
    res = _finalize("Vann Molyvann designed it.", "EN", {"webOutcome": outcome})
    assert res["content"] == f"Vann Molyvann designed it.\n\n{features.web_note(outcome)}"
    assert features.WEB_NOTES[outcome][1] in res["content"]  # Khmer line too


@pytest.mark.parametrize("outcome", ["SEARCHED", "SKIPPED", None])
def test_no_note_when_sources_were_used_or_not_needed(outcome):
    res = _finalize("Hello! How can I help?", "EN", {"webOutcome": outcome} if outcome else {})
    assert res["content"] == "Hello! How can I help?"


def test_unavailable_note_says_how_to_bring_it_back():
    assert "./start.sh" in features.web_note("UNAVAILABLE") and "./start.sh" not in features.web_note("NO_RESULTS")


def test_web_and_translation_notes_together_are_stripped_from_history(monkeypatch):
    from app.harness.history import clean_assistant
    from app.harness.structured import task_text
    from app.models import translator

    monkeypatch.setattr(translator, "available", lambda: False)
    res = _finalize("Vann Molyvann designed it.", "KM", {"webOutcome": "NO_RESULTS"})
    assert res["content"].endswith(features.translation_note("answer"))
    assert clean_assistant(res["content"]) == "Vann Molyvann designed it."
    text = task_text("TITLE", {"conversation": {"user": "who?", "assistant": res["content"]}})
    assert text == "CONVERSATION:\nUser: who?\nAssistant: Vann Molyvann designed it."


def test_note_is_safe_with_the_house_style_and_idempotent():
    from app.harness.finalize import finalize

    first = _finalize("Vann Molyvann designed it.", "EN", {"webOutcome": "NO_RESULTS"})
    again = asyncio.run(
        finalize(
            {
                "task": "MESSAGE",
                "attempt": 1,
                "user": {"guardProfile": "STANDARD", "outputLanguage": "EN"},
                "provider": {"kind": "HOST"},
                "context": {"pipeline": "CHAT", "modelInput": "q", "outputLanguage": "EN", "answerFormat": {}},
                "output": {"content": first["content"], "finishReason": "STOP"},
            }
        )
    )
    assert again["content"] == first["content"]  # the style step leaves the note as it is


def test_model_test_grading_never_sees_the_note(rules):
    # Model Test cases never get a webOutcome (prepare only sets it for chat turns), and grading uses the text
    # before notes; the suite has no web cases. Pin that no core case would ask for web search.
    assert all(c.raw.get("pipeline") != "WEB" for c in rules.suites["core"].cases)


# ---------------------------------------------------------------- limits and the evidence budget


def test_web_limits(rules):
    w = rules.harness["web"]
    assert (w["maxResults"], w["maxPagesToFetch"], w["maxChunks"], w["maxChunksPerPage"]) == (10, 8, 8, 2)
    assert (w["maxChunksEmbeddedPerPage"], w["fetchTimeoutSeconds"], w["maxPerDomain"]) == (16, 8, 2)


def test_only_eight_pages_are_read(rules):
    many = [{"url": f"https://s{i}.example.org/p", "title": f"T{i}"} for i in range(10)]
    assert len(evidence.pick_pages(many, rules)) == 8
    same = [{"url": f"https://one.example.org/p{i}", "title": f"T{i}"} for i in range(5)]
    assert len(evidence.pick_pages(same, rules)) == 2  # per-domain cap


async def test_8192_context_gets_eight_chunks_within_the_budget(live, web, rules):
    web["results"] = _results(6)
    data = (await _events(_req(QUESTION)))[-1][1]
    ctx = data["context"]
    joined = sum(s["text"].count("\n…\n") + 1 for s in ctx["sources"])
    assert joined == 8 and 4 <= len(ctx["sources"]) <= 6  # at most 2 chunks per page, merged into one source


async def test_4096_context_gets_fewer_chunks_and_a_complete_prompt(live, web, rules):
    from app.harness.budget import est_tokens
    from app.harness.profiles import resolve_profile

    web["results"] = _results(6)
    profile = resolve_profile(rules.models, "BROWSER", "llama3.2", {})
    assert profile["contextWindow"] == 4096
    data = (await _events(_req(QUESTION, profile=profile, kind="BROWSER")))[-1][1]
    chunks = sum(s["text"].count("\n…\n") + 1 for s in data["context"]["sources"])
    assert 1 <= chunks < 8
    total = sum(est_tokens(m["content"], rules.harness, 1.0) for m in data["messages"])
    assert total + data["params"]["maxTokens"] <= 4096


async def test_sources_keep_their_citations_with_more_pages(live, web):
    web["results"] = _results(8)
    ctx = _last(await _events(_req(QUESTION)))
    assert [s["n"] for s in ctx["sources"]] == list(range(1, len(ctx["sources"]) + 1))
    assert len({s["url"] for s in ctx["sources"]}) == len(ctx["sources"])  # one numbered source per page


# ---------------------------------------------------------------- live-view status events


async def test_event_order_and_payloads(live, web):
    events = await _events(_req(QUESTION))
    st = _statuses(events)
    stages = [s["stage"] for s in st]
    i_search = stages.index("SEARCHING")
    assert st[i_search]["web"] == {"query": web["query"]}
    results = st[i_search + 1]
    assert results["stage"] == "READING"
    assert results["web"]["results"] == [
        {"title": f"Page {i}", "domain": f"site{i}.example.org"} for i in range(len(web["results"]))
    ]
    pages = [s["web"]["page"] for s in st if "page" in s.get("web", {})]
    n = len(web["results"])
    assert len(pages) == 2 * n and {p["total"] for p in pages} == {n}
    for i in range(n):
        mine = [p for p in pages if p["index"] == i]
        assert [p["state"] for p in mine] == ["OPENING", "READ"]
        assert mine[0]["title"] == f"Page {i}" and mine[0]["domain"] == f"site{i}.example.org"
    last_page = max(i for i, s in enumerate(st) if "page" in s.get("web", {}))
    assert stages.index("BUILDING_PROMPT") > last_page
    assert all(set(s["web"]) <= {"query", "results", "page"} for s in st if "web" in s)


async def test_results_are_capped_and_titles_cleaned(live, web, rules):
    web["results"] = [
        {"url": f"https://s{i}.example.org/a/b?x=1", "title": "A‮\x07 very\n\tlong title " + "word " * 40}
        for i in range(12)
    ]
    st = _statuses(await _events(_req(QUESTION)))
    rows = next(s["web"]["results"] for s in st if "results" in s.get("web", {}))
    assert len(rows) == 8
    for row in rows:
        assert len(row["title"]) <= 120 and row["title"].endswith("…")
        assert "‮" not in row["title"] and "\x07" not in row["title"] and "\n" not in row["title"]
        assert row["domain"].endswith(".example.org") and "/" not in row["domain"]


async def test_a_failing_page_is_skipped_in_the_events(live, web, monkeypatch):
    bad = web["results"][1]["url"]

    async def fetch(url, title, published, r):
        if url == bad:
            raise ValueError("bad page")
        return [_chunk(url, 0, 0.9)]

    monkeypatch.setattr(evidence, "_fetch_page", fetch)
    st = _statuses(await _events(_req(QUESTION)))
    pages = [s["web"]["page"] for s in st if "page" in s.get("web", {})]
    assert [p["state"] for p in pages if p["index"] == 1] == ["OPENING", "SKIPPED"]
    assert all(p["state"] != "SKIPPED" for p in pages if p["index"] != 1)


async def test_no_results_sends_no_result_rows(live, web):
    web["results"] = []
    st = _statuses(await _events(_req(QUESTION)))
    # the question, then one retry with the simpler query (the gap is kept by search_results)
    assert [s.get("web") for s in st if s["stage"] == "SEARCHING"] == [
        {"query": "Independence Monument opening hours today"},
        {"query": "Independence Monument opening hours"},
    ]
    assert all("results" not in s.get("web", {}) and "page" not in s.get("web", {}) for s in st)


async def test_closing_the_stream_cancels_the_fetches(rules, monkeypatch):
    started, cancelled = [], []

    async def slow(url, title, published, r):
        started.append(url)
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            cancelled.append(url)
            raise
        return []

    monkeypatch.setattr(evidence, "_fetch_page", slow)
    stream = evidence.gather_stream("q", _results(3), rules)
    first = await stream.__anext__()
    assert first[0] == "page" and first[1]["state"] == "OPENING"
    await stream.aclose()
    await asyncio.sleep(0)
    assert len(cancelled) == len(started) == 3


# ---------------------------------------------------------------- QA round 1


@pytest.mark.parametrize(
    "content",
    [
        "what is 20% of the population of Cambodia",
        "what is the gdp of France plus 5%",
        "population of cambodia divided by 25 provinces how many people each",
    ],
)
async def test_a_calculation_with_a_fact_searches(live, web, content):
    ctx = _last(await _events(_req(content)))
    assert web["searched"] == 1 and ctx["webOutcome"] == "SEARCHED"


@pytest.mark.parametrize("content", ["What is 15% of 240?", "calculate 1234 * 5678 please", "how much is 7 plus 8"])
async def test_a_bare_calculation_skips(live, web, content):
    name, data = (await _events(_req(content)))[-1]  # written by code from the tool (owner, 2026-12-02)
    assert name == "answer" and data["context"]["toolAnswer"] is True
    assert web["searched"] == 0 and data["context"]["webOutcome"] == "SKIPPED"


def test_only_calculation(rules):
    from app.harness.router import _only_calculation

    cfg = rules.harness["web"]["skip"]
    assert _only_calculation("What is 15% of 240?", cfg)
    assert not _only_calculation("what is 20% of the population of Cambodia", cfg)
    assert not _only_calculation("15 ការគុណ 4", cfg)  # a word the list does not know: search


@pytest.mark.parametrize(
    "content",
    [
        "summarize this https://example.org/article",
        "make it shorter and add the latest news about Phnom Penh",
    ],
)
async def test_a_follow_up_with_a_topic_in_the_tail_searches(live, web, content):
    ctx = _last(await _events(_req(content, EARLIER)))
    assert web["searched"] == 1 and ctx["webOutcome"] == "SEARCHED"


@pytest.mark.parametrize(
    "content",
    [
        "summarize your answer in 3 bullet points",
        "rewrite it in simpler words for kids",
        "put it in a table",
        "make it shorter please",
        "translate that into Khmer please",
        "simplify it",
    ],
)
async def test_a_follow_up_with_only_format_words_skips(live, web, content):
    events = await _events(_req(content, EARLIER))
    assert web["searched"] == 0
    if events[-1][0] != "answer":  # "translate that into Khmer please": translated by code (owner, 2026-12-02)
        assert _last(events)["webOutcome"] == "SKIPPED"


@pytest.mark.parametrize(
    "content", ["teach me Python and what is the newest Python version", "Draw a cat, and what is the weather today?"]
)
async def test_a_second_question_beats_the_intent_skips(live, web, content):
    ctx = _last(await _events(_req(content)))
    assert web["searched"] == 1 and ctx["webOutcome"] == "SEARCHED"


@pytest.mark.parametrize(
    "body",
    ["[1, 2]", "null", '"a string"', '{"results": "x"}', '{"results": {"url": "https://a.org"}}', "42"],
)
async def test_a_malformed_searxng_answer_is_unavailable(monkeypatch, body):
    import httpx

    from app.web import searxng

    real = httpx.AsyncClient
    transport = httpx.MockTransport(lambda req: httpx.Response(200, content=body.encode()))
    monkeypatch.setattr(searxng.httpx, "AsyncClient", lambda **kw: real(transport=transport, **kw))
    with pytest.raises(ServiceError) as e:
        await searxng.search("q", 1, 8)
    assert e.value.code == "WEB_UNAVAILABLE"


async def test_searxng_results_that_are_not_objects_are_skipped(monkeypatch):
    import httpx

    from app.web import searxng

    body = '{"results": [1, "a", null, [], {"url": "https://a.org/x", "title": "A"}]}'
    real = httpx.AsyncClient
    transport = httpx.MockTransport(lambda req: httpx.Response(200, content=body.encode()))
    monkeypatch.setattr(searxng.httpx, "AsyncClient", lambda **kw: real(transport=transport, **kw))
    out = await searxng.search("q", 1, 8)
    assert [r["url"] for r in out] == ["https://a.org/x"]


async def test_a_malformed_searxng_answer_falls_back_to_chat(live, web, monkeypatch):
    import httpx

    from app.web import searxng

    real = httpx.AsyncClient
    transport = httpx.MockTransport(lambda req: httpx.Response(200, content=b"[1]"))
    monkeypatch.setattr(searxng.httpx, "AsyncClient", lambda **kw: real(transport=transport, **kw))
    monkeypatch.setattr(evidence, "search_results", lambda q, s, r, **_: searxng.search(q, s, 8))
    ctx = _last(await _events(_req(QUESTION)))
    assert ctx["webOutcome"] == "UNAVAILABLE" and ctx["pipeline"] == "CHAT"


BAD = "؜⁠­￹￺￻\U000e0041\U000e007f‮  \x07​"


def test_titles_lose_every_format_character():
    t = evidence.display_title(f"Ang{BAD}kor  Wat")
    assert t == "Ang kor Wat"
    assert all(ch not in t for ch in BAD)


@pytest.mark.parametrize(
    ("url", "domain"),
    [
        ("https://www.Example.org/a/b?c=1", "example.org"),
        ("https://exa‮mple.org/a", "example.org"),  # the control character is dropped
        ("https://exa_mple.org/a", ""),  # not a valid host name
        ("https://bücher.de/x", "xn--bcher-kva.de"),  # IDN as punycode
        ("https://10.0.0.1/x", "10.0.0.1"),
    ],
)
def test_domains_are_cleaned_host_names(url, domain):
    assert evidence.display_domain(url) == domain


async def test_event_and_source_titles_are_cleaned(live, web):
    web["results"] = [{"url": "https://site0.example.org/a", "title": f"Mon{BAD}ument"}]
    web["pages"] = {"https://site0.example.org/a": [_chunk("https://site0.example.org/a", 0, 0.9)]}
    web["pages"]["https://site0.example.org/a"][0].title = f"Mon{BAD}ument page"
    events = await _events(_req(QUESTION))
    rows = next(s["web"]["results"] for s in _statuses(events) if "results" in s.get("web", {}))
    assert rows == [{"title": "Mon ument", "domain": "site0.example.org"}]
    assert _last(events)["sources"][0]["title"] == "Mon ument page"


# ---------------------------------------------------------------- QA live check: follow-up topic, copied labels

ANGKOR = [
    {"role": "user", "content": "Who built Angkor Wat and when?"},
    {"role": "assistant", "content": "King Suryavarman II built it in the 12th century [1]."},
    {"role": "user", "content": "make it shorter"},
    {"role": "assistant", "content": "Suryavarman II, 12th century [1]."},
    {"role": "user", "content": "answer in Khmer"},
    {"role": "assistant", "content": "ព្រះបាទសូរ្យវរ្ម័នទី២។"},
]


@pytest.mark.parametrize("last", ["make it shorter", "as a table", "rewrite it in simpler words", "answer in Khmer"])
def test_topic_passes_over_messages_about_the_earlier_answer(rules, last):
    from app.harness.followup import topic

    history = [*ANGKOR[:2], {"role": "user", "content": last}, {"role": "assistant", "content": "…"}]
    assert topic(history, None, rules) == "Who built Angkor Wat and when?"
    assert topic(ANGKOR, None, rules) == "Who built Angkor Wat and when?"


def test_topic_keeps_a_new_question(rules):
    from app.harness.followup import topic

    history = [
        *ANGKOR,
        {"role": "user", "content": "summarize the history of Phnom Penh"},
        {"role": "assistant", "content": "…"},
    ]
    assert topic(history, None, rules) == "summarize the history of Phnom Penh"


async def test_check_the_web_after_format_requests_searches_the_real_topic(live, web):
    ctx = _last(await _events(_req("check the web", ANGKOR)))
    assert web["searched"] == 1 and "Angkor Wat" in web["query"] and "shorter" not in web["query"]
    assert ctx["webOutcome"] == "SEARCHED"


@pytest.mark.parametrize(
    ("raw", "clean"),
    [
        ("According to **Source 1** [1], it was built in 1150.", "According to the source [1], it was built in 1150."),
        ("**Source 2** [2] says it took 30 years.", "The source [2] says it took 30 years."),
        ("It took 30 years [2] (Source 2).", "It took 30 years [2]."),
        ("It took 30 years (Source 2) [2].", "It took 30 years [2]."),
        (
            "It was a temple. SOURCE 1 [1] calls it the largest.",
            "It was a temple. The source [1] calls it the largest.",
        ),
        ("In Source 3 [3], the date is 1150.", "In the source [3], the date is 1150."),
        ("This is not directly stated in the REFERENCE DATA [1].", "This is not directly stated in the sources [1]."),
        ("- **Source 1** [1, 2] names Suryavarman II.", "- The source [1, 2] names Suryavarman II."),
    ],
)
def test_copied_source_labels_are_rewritten(rules, raw, clean):
    from app.harness import source_labels

    cfg = rules.harness["style"]
    assert source_labels.clean(raw, cfg) == clean
    assert source_labels.clean(clean, cfg) == clean  # idempotent


@pytest.mark.parametrize(
    "text",
    [
        "Source 1 says it was built in 1150, see the table.",  # no citation next to it: left alone
        "Use `print('Source 1 [1]')` to show it [1].",  # inline code
        "```python\nprint('According to Source 1 [1]')\n```\nIt is code [1].",  # fenced code
        "The open-source 1 GB build is free [1].",
    ],
)
def test_labels_in_code_or_without_a_citation_stay(rules, text):
    from app.harness import source_labels

    assert source_labels.clean(text, rules.harness["style"]) == text


def test_finalize_rewrites_labels_in_web_answers(monkeypatch):
    from app.harness import grounding

    async def verify(text, sources, embs, gcfg, abstain_text):
        return text, {
            "level": "GROUNDED",
            "supportedRatio": 1.0,
            "sentences": [],
            "removedUrls": [],
            "removedCitations": 0,
            "hasSpecificFacts": False,
        }

    async def no_embs(*a, **k):
        return []

    monkeypatch.setattr(grounding, "verify", verify)
    monkeypatch.setattr(grounding, "source_embeddings", no_embs, raising=False)
    src = [{"n": 1, "kind": "WEB", "title": "A", "url": "https://a.org", "text": "Built in 1150.", "snippet": ""}]
    res = _finalize("According to **Source 1** [1], it was built in 1150.", "EN", {"pipeline": "WEB", "sources": src})
    assert res["content"] == "It was built in 1150 [1]."  # the label, then the source talk around it (F3c)


def test_web_and_rag_modes_forbid_the_labels(rules):
    for pipeline in ("WEB", "RAG"):
        mode = rules.mode_for("MESSAGE", pipeline)
        assert 'Never write "Source 1", "SOURCE"' in mode.instructions and "REFERENCE DATA" in mode.instructions


# ---------------------------------------------------------------- the fallback answer (Part C)

WEATHER_TURNS = [
    "what is the weather like in cambodia",
    "right now",
    "didn't you do the web search how are you dont know",
]


@pytest.mark.parametrize(
    ("error", "outcome", "note"),
    [
        (None, "NO_RESULTS", "web_no_results"),
        (
            ServiceError("WEB_UNAVAILABLE", "refusing", 503, {"reason": "ENGINES_REFUSING"}),
            "UNAVAILABLE",
            "web_unavailable",
        ),
    ],
)
async def test_weather_conversation_says_the_search_was_tried(live, web, rules, error, outcome, note):
    """The three-turn conversation the owner had: every turn searches, gets nothing, and the model is told that the
    search was tried — never the old "suggest turning on web search" note, so it cannot claim it has no web access."""
    notes = rules.harness["router"]["notes"]
    web["results"], web["search_error"] = [], error
    history: list[dict] = []
    # the cleaned queries: "weather cambodia" (nothing simpler to retry), then "weather cambodia right now" twice
    # (the complaint searches the earlier question again); after "nothing usable" once more without "right now"
    queries = ["weather cambodia", "weather cambodia right now", "weather cambodia right now"]
    for text, query in zip(WEATHER_TURNS, queries, strict=True):
        before = web["searched"]
        events = await _events(_req(text, list(history)))
        ctx, user = _last(events), events[-1][1]["messages"][-1]["content"]
        retry = outcome == "NO_RESULTS" and query != "weather cambodia"
        assert web["searched"] - before == (2 if retry else 1), text  # the search was really tried on every turn
        tried = [st["web"]["query"] for st in _statuses(events) if st["stage"] == "SEARCHING"]
        assert tried == [query] + (["weather cambodia"] if retry else []), text
        assert ctx.get("webRetry") == ({"query": "weather cambodia", "found": False} if retry else None), text
        assert ctx["webOutcome"] == outcome and ctx["pipeline"] == "CHAT", text
        assert notes[note] in user and notes["current_info"] not in user, text
        assert all(s["type"] != "TURN_ON_WEB_SEARCH" for s in ctx["routing"]["suggestions"]), text
        assert "weather" in web["query"].lower(), (text, web["query"])  # the follow-ups search the weather question
        history += [{"role": "user", "content": text}, {"role": "assistant", "content": "Cambodia is hot all year."}]


@pytest.mark.parametrize("key", ["web_no_results", "web_unavailable"])
def test_fallback_notes_forbid_claiming_no_web_access(rules, key):
    text = rules.harness["router"]["notes"][key].lower()
    assert "this time" in text and "never say that you cannot search the web" in text
    assert "real-time access" in text and "turning on web search" not in text


# ---------------------------------------------------------------- a new chat's first greeting (Part C item 6)


@pytest.mark.parametrize("text", ["heyyy wassup", "yo sup bro", "hiii", "hey how r u", "hello there!", "whats up"])
async def test_first_greeting_gets_only_the_greeting_note(live, web, rules, text):
    """llama3.2 invented earlier talk in a new chat ("you were asking me some questions earlier"): a greeting gets one
    note that asks for a short greeting back and nothing else, and no search."""
    data = (await _events(_req(text)))[-1][1]
    ctx, user = data["context"], data["messages"][-1]["content"]
    assert ctx["routing"]["intents"] == ["GREETING"] and ctx["webOutcome"] == "SKIPPED" and web["searched"] == 0
    assert ctx["routing"]["notes"] == [rules.harness["router"]["notes"]["greeting"]]
    assert user.startswith(rules.harness["router"]["notes"]["greeting"]) and user.endswith(text)
    assert [m["role"] for m in data["messages"]] == ["system", "user"]  # no history block in a new chat


@pytest.mark.parametrize(
    "text", ["hey can you explain how angkor wat was built", "hi, who designed the independence monument"]
)
def test_a_greeting_with_a_question_is_not_a_greeting(rules, text):
    from tests.test_search_decision import decide

    assert decide(rules, text) is None  # searched, answered as a question


async def test_each_web_source_lists_the_chunks_it_was_built_from(live, web, rules):
    """SourceDto.chunkIds (agreed with the backend): every stored chunk joined into a source, in order, at most 20."""
    web["results"] = _results(6)
    ctx = (await _events(_req(QUESTION)))[-1][1]["context"]
    for s in ctx["sources"]:
        ids = s.get("chunkIds") or []
        assert ids and ids[0] == s["chunkId"] and len(ids) == s["text"].count("\n…\n") + 1 and len(ids) <= 20
