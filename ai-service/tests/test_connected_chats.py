# ruff: noqa: F811 — the fixtures imported from test_features / test_web_default are used as parameters
"""A connected conversation (owner 2026-12-02: "the conversation should be connected to each other so it doesn't
lose its context"; rules/harness.yaml → chatState). 30 scripted chats (20 English, 10 Khmer), 3 to 6 turns each,
through the real prepare with a fake search engine and a fake translator, no model. For every turn: what kind of event
it ends in, what the model is asked (the user part of the last prompt message), the search query, and that an earlier
topic's facts never reach the prompt after the topic changed."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import pytest

from tests.test_features import _events, isolated, live, rembg_home, up  # noqa: F401
from tests.test_web_default import _req, web  # noqa: F401

FROM_ANSWER = "I've put this answer into a page. You can edit it there."
ASK_ABOUT = (
    'What should the document be about? Tell me the topic, for example "a report about rice farming in Cambodia".'
)

# canned assistant answers: a distinctive fact per topic, to catch one topic's facts leaking into another's prompt
ANSWERS = {
    "java": "Java is a programming language released by Sun Microsystems in 1995. It runs on the JVM.",
    "python": "Python is a programming language created by Guido van Rossum in 1991. It is easy to read.",
    "photosynthesis": "Photosynthesis is how plants turn sunlight, water and CO2 into glucose and oxygen "
    "in chloroplasts.",
    "france": "The capital of France is Paris, on the Seine.",
    "germany": "The capital of Germany is Berlin.",
    "weather": "It is hot and humid in Phnom Penh today, about 34 °C.",
    "angkor": "Angkor Wat was built by King Suryavarman II in the 12th century.",
    "spring": "Spring Boot is a Java framework that makes stand-alone Spring applications with embedded Tomcat.",
    "volcano": "A volcano is an opening in the crust where magma erupts; Mount Fuji is one.",
    "earthquake": "An earthquake is shaking of the ground caused by moving tectonic plates.",
    "planets": "The planets are Mercury, Venus, Earth, Mars, Jupiter, Saturn, Uranus and Neptune.",
    "pm": "Hun Manet has been Prime Minister of Cambodia since 2023.",
    "math": "15 × 4 = 60.",
    "phnompenh": "Phnom Penh is the capital of Cambodia, on the Mekong.",
    "rice": "Rice grows in flooded paddies and is Cambodia's main crop.",
    "generic": "Here is more about it.",
}

KM_EN = {  # the fake NLLB: Khmer → English for the Khmer chats
    "តើចាវ៉ាជាអ្វី?": "What is Java?",
    "ពន្យល់បន្ថែម": "Explain more",
    "ហេតុអ្វី?": "Why?",
    "ឧទាហរណ៍មួយទៀត": "Another example",
    "តើភ្នំពេញជាអ្វី?": "What is Phnom Penh?",
    "ស្វែងរកព័ត៌មានបន្ថែមពីអ៊ីនធឺណិត": "Find more information from the internet",
    "តើស្រូវដុះយ៉ាងដូចម្តេច?": "How does rice grow?",
    "ចុះប្រទេសថៃវិញ": "Go to Thailand.",
    "តើរដ្ឋធានីនៃប្រទេសកម្ពុជាគឺជាអ្វី?": "What is the capital of Cambodia?",
    "ដាក់វាចូលក្នុងឯកសារ": "Put it in the document",
    "តើរស្មីសំយោគជាអ្វី?": "What is photosynthesis?",
    "បន្ថែមទៀត": "More",
}


@pytest.fixture
def nllb(monkeypatch):
    from app.models import translator

    async def fake(text, src, tgt):
        if src == "KM":
            return KM_EN.get(text.strip(), text)
        return "ចម្លើយជាភាសាខ្មែរ។"

    monkeypatch.setattr(translator, "available", lambda: True)
    monkeypatch.setattr(translator, "translate_markdown", fake)


@dataclass
class Turn:
    msg: str
    kind: str = "prepared"  # prepared | page | answer
    asks: list[str] = field(default_factory=list)  # in the model's question (the user part), case-insensitive
    asks_not: list[str] = field(default_factory=list)
    query: list[str] = field(default_factory=list)  # in the search query
    query_not: list[str] = field(default_factory=list)
    searched: bool | None = None
    reply: str = "generic"  # the canned answer appended to the history after this turn
    pages: dict[str, Any] | None = None
    check: Any = None  # extra check on (name, data)
    kq: list[str] = field(default_factory=list)  # a Khmer first question: searched as typed (not checked)


AUTO = {"mode": "AUTO", "canCreate": True}
DOCKED = {
    "mode": "EDIT",
    "canCreate": True,
    "open": {"id": "p-1", "title": "Spring boot application", "markdown": "## Introduction\n\n" + ANSWERS["spring"],
             "truncated": False, "hasSelection": False, "cursorSection": 1},
}  # fmt: skip


def _user_part(data: dict) -> str:
    last = data["messages"][-1]["content"]
    return last.split("USER MESSAGE:\n", 1)[-1].split("QUESTION: ", 1)[-1]


async def _run(web: dict, turns: list[Turn], history: list[dict] | None = None) -> None:
    history = list(history or [])
    for t in turns:
        web.pop("query", None)
        before = web["searched"]
        req = _req(t.msg, list(history))
        # these chats check how a follow-up's search words are built, so every fact question is searched ("Search only
        # when needed" off); the smart search decision has its own tests (tests/test_search_tiers.py)
        req["disabledRules"] = ["quality.smart_search"]
        if t.pages is not None:
            req["pages"] = t.pages
        if any(m["role"] == "assistant" for m in history):  # the backend sends the last answer's id and status
            req["previousAnswer"] = {"messageId": f"m-{len(history)}", "status": "COMPLETE", "finishReason": "STOP",
                                     "truncated": False, "sources": []}  # fmt: skip
        events = await _events(req)
        name, data = events[-1]
        assert name == t.kind, (t.msg, name, data.get("content") if isinstance(data, dict) else data)
        if name == "prepared":
            asked = _user_part(data).casefold()
            prompt = "\n".join(m["content"] for m in data["messages"]).casefold()
            for w in t.asks:
                assert w.casefold() in asked, (t.msg, w, asked)
            for w in t.asks_not:
                assert w.casefold() not in prompt, (t.msg, w)
        q = (web.get("query") or "").casefold()
        for w in t.query:
            assert w.casefold() in q, (t.msg, w, q)
        for w in t.query_not:
            assert w.casefold() not in q, (t.msg, w, q)
        if t.searched is not None:
            assert (web["searched"] > before) == t.searched, (t.msg, web["searched"] - before)
        if t.check:
            t.check(name, data)
        reply = (
            FROM_ANSWER
            if name == "page" and "fromMessage" in data
            else (data.get("content") if name in ("answer", "page") else ANSWERS[t.reply])
        )
        history += [{"role": "user", "content": t.msg}, {"role": "assistant", "content": reply}]


def _plan_topic(*words: str):
    def check(name, data):
        assert "plan" in data, data
        topic = data["plan"]["topic"].casefold()
        assert all(w in topic for w in words), topic

    return check


def _page_web(name, data):
    assert data["context"].get("pageWebNote") is True and data["context"]["pipeline"] == "WEB"


def _ask_topic(name, data):
    assert data["context"]["conversation"] == {"action": "ASK_TOPIC"} and data["sources"] == []


EN_CHATS: dict[str, tuple[list[Turn], list[dict] | None]] = {
    "pointers keep java": (
        [
            Turn("what is java programming", query=["java"], reply="java"),
            Turn("why?", asks=["java"], query=["java"]),
            Turn("another example", asks=["java"], query=["java"]),
            Turn("explain again", asks=["java"]),  # a rewrite-like chip: the earlier answer explained again
        ],
        None,
    ),
    "topic change java to python": (
        [
            Turn("what is java programming", query=["java"], reply="java"),
            Turn("what is python", query=["python"], query_not=["java"], asks_not=["sun microsystems"], reply="python"),
            Turn("why is it popular?", query=["python"], query_not=["java"], asks_not=["sun microsystems"]),
            Turn("tell me more", asks=["python"], query=["python"], asks_not=["sun microsystems"]),
        ],
        None,
    ),
    "more information keeps photosynthesis": (
        [
            Turn("what is photosynthesis", query=["photosynthesis"], reply="photosynthesis"),
            Turn("tell me more", asks=["photosynthesis"], query=["photosynthesis"]),
            Turn("add more information", asks=["photosynthesis"], query=["photosynthesis"]),
            Turn("go find more", asks=["photosynthesis"], query=["photosynthesis"]),
        ],
        None,
    ),
    "ellipsis and why": (
        [
            Turn("what is the capital of france", query=["france"], reply="france"),
            Turn("and germany?", query=["germany"], query_not=["france"], reply="germany"),
            Turn("why?", asks=["germany"], query=["germany"]),
        ],
        None,
    ),
    "weather tomorrow then more": (
        [
            Turn("what is the weather in phnom penh", query=["phnom penh"], reply="weather"),
            Turn("what about tomorrow", query=["phnom penh", "tomorrow"]),
            Turn("more", asks=["phnom penh"], query=["phnom penh"]),
        ],
        None,
    ),
    "website follow-up": (
        [
            Turn("who built angkor wat", query=["angkor"], reply="angkor"),
            Turn(
                "go find more information from the website",
                asks=["angkor"],
                query=["angkor"],
                query_not=["website", "there"],
            ),
            Turn("in more detail please", asks=["angkor"]),
        ],
        None,
    ),  # fmt: skip
    "return to java by name": (
        [
            Turn("what is java programming", query=["java"], reply="java"),
            Turn("what is python", query=["python"], asks_not=["sun microsystems"], reply="python"),
            Turn("back to java, who created it?", query=["java"], asks_not=["guido"], reply="java"),
            Turn("why?", asks=["java"], query=["java"], query_not=["python"]),
        ],
        None,
    ),
    "tool in the middle": (
        [
            Turn("what is photosynthesis", query=["photosynthesis"], reply="photosynthesis"),
            Turn("what is 15 * 4", kind="answer", searched=False),
            Turn("why do plants need photosynthesis?", query=["photosynthesis"], reply="photosynthesis"),
            Turn("another example", asks=["photosynthesis"], query=["photosynthesis"]),
        ],
        None,
    ),
    "page from answer then web research": (
        [
            Turn("what is spring boot", query=["spring boot"], reply="spring", pages=AUTO),
            Turn("put it in the document", kind="page", pages=AUTO, searched=False),
            Turn(
                "add more information in there , go find more information from the website",
                pages=DOCKED,
                asks=["spring boot"],
                query=["spring boot"],
                query_not=["website", "there"],
                check=_page_web,
            ),
        ],
        None,
    ),  # fmt: skip
    "the owner's spring boot chat, turn 1": (
        [
            Turn(
                "create a document for me with spring information in it",
                kind="page",
                pages=AUTO,
                check=_plan_topic("spring"),
            )
        ],
        None,
    ),  # fmt: skip
    "the owner's spring boot chat, the reply to the fixed question": (
        [
            Turn("create me a document", kind="answer", pages=AUTO),
            Turn("spring boot application", kind="page", pages=AUTO, check=_plan_topic("spring boot application")),
        ],
        None,
    ),
    "the owner's spring boot chat as it happened": (
        [
            Turn("put it in the document", kind="page", pages=AUTO),
            Turn(
                "add more information in there , go find more information from the website",
                pages=DOCKED,
                asks=["spring boot application"],
                query=["spring boot application"],
                query_not=["website", "there", "information"],
                asks_not=["sky"],
                check=_page_web,
            ),
            Turn("why?", pages=DOCKED, asks=["spring boot"]),
        ],
        [
            {"role": "user", "content": "create a document for me with spring information in it"},
            {"role": "assistant", "content": ASK_ABOUT},
            {"role": "user", "content": "spring boot application"},
            {"role": "assistant", "content": ANSWERS["spring"]},
        ],
    ),  # fmt: skip
    "nothing to continue asks": (
        [
            Turn("tell me more", kind="answer", searched=False, check=_ask_topic),
            Turn("why?", kind="answer", searched=False, check=_ask_topic),
            Turn("what is a volcano", query=["volcano"], reply="volcano"),
            Turn("why?", asks=["volcano"], query=["volcano"]),
        ],
        None,
    ),
    "a cancel after the fixed question": (
        [
            Turn("create me a document", kind="answer", pages=AUTO),
            Turn("never mind, what is python", pages=AUTO, query=["python"], reply="python"),
            Turn("why?", asks=["python"], query=["python"]),
        ],
        None,
    ),
    "thanks is not a follow-up": (
        [
            Turn("what is java programming", query=["java"], reply="java"),
            Turn("thanks", asks_not=[], searched=False, check=lambda n, d: _assert_eq(_user_part(d), "thanks")),
            Turn("why?", asks=["java"]),
        ],
        None,
    ),
    "challenge and rewrite keep their own handling": (
        [
            Turn("who built angkor wat", query=["angkor"], reply="angkor"),
            Turn("are you sure?", query=["angkor"]),
            Turn("make it shorter", searched=False, check=lambda n, d: _assert_true(d["context"].get("rewrite"))),
            Turn("in khmer", kind="answer", searched=False),
        ],
        None,
    ),
    "pronoun chain": (
        [
            Turn("who is the prime minister of cambodia", query=["prime minister"], reply="pm"),
            Turn("how old is he", query=["prime minister"]),
            Turn("tell me more", asks=["prime minister"], query=["prime minister"]),
        ],
        None,
    ),
    "the first one": (
        [
            Turn("what are the planets of the solar system", query=["planets"], reply="planets"),
            Turn("tell me about the first one", asks=["planets"]),  # no search signal: answered from the chat
            Turn("and the second one", asks=["planets"]),
        ],
        None,
    ),
    "volcano to earthquake": (
        [
            Turn("what is a volcano", query=["volcano"], reply="volcano"),
            Turn(
                "what is an earthquake",
                query=["earthquake"],
                query_not=["volcano"],
                asks_not=["fuji"],
                reply="earthquake",
            ),
            Turn("how is it measured?", query=["earthquake"], query_not=["volcano"], asks_not=["fuji"]),
            Turn("example", asks=["earthquake"], query=["earthquake"], asks_not=["fuji"]),
        ],
        None,
    ),  # fmt: skip
    "conversation recall is not a follow-up": (
        [
            Turn("what is java programming", query=["java"], reply="java"),
            Turn("what is python", query=["python"], reply="python"),
            Turn(
                "what was my first question?",
                searched=False,
                check=lambda n, d: _assert_true("CONVERSATION" in d["context"]["routing"]["intents"]),
            ),
        ],
        None,
    ),  # fmt: skip
}

KM_CHATS: dict[str, tuple[list[Turn], list[dict] | None]] = {
    "km pointers keep java": (
        [
            Turn("តើចាវ៉ាជាអ្វី?", searched=True, kq=["java"], reply="java"),
            Turn("ពន្យល់បន្ថែម", asks=["java"], query=["java"]),
            Turn("ហេតុអ្វី?", asks=["java"], query=["java"]),
            Turn("ឧទាហរណ៍មួយទៀត", asks=["java"], query=["java"]),
        ],
        None,
    ),
    "km topic change": (
        [
            Turn("តើចាវ៉ាជាអ្វី?", searched=True, kq=["java"], reply="java"),
            Turn(
                "តើភ្នំពេញជាអ្វី?",
                searched=True,
                kq=["phnom penh"],
                query_not=["java"],
                asks_not=["sun microsystems"],
                reply="phnompenh",
            ),
            Turn("ពន្យល់បន្ថែម", asks=["phnom penh"], query=["phnom penh"], asks_not=["sun microsystems"]),
        ],
        None,
    ),  # fmt: skip
    "km in english in the middle": (
        [
            Turn("តើរស្មីសំយោគជាអ្វី?", searched=True, kq=["photosynthesis"], reply="photosynthesis"),
            Turn("in English", kind="answer", searched=False),
            Turn("ពន្យល់បន្ថែម", asks=["photosynthesis"], query=["photosynthesis"]),
        ],
        None,
    ),
    "km web follow-up": (
        [
            Turn("តើស្រូវដុះយ៉ាងដូចម្តេច?", searched=True, kq=["rice"], reply="rice"),
            Turn("ស្វែងរកព័ត៌មានបន្ថែមពីអ៊ីនធឺណិត", asks=["rice"], query=["rice"], query_not=["internet"]),
            Turn("បន្ថែមទៀត", asks=["rice"], query=["rice"]),
        ],
        None,
    ),
    "km ellipsis": (
        [
            Turn("តើរដ្ឋធានីនៃប្រទេសកម្ពុជាគឺជាអ្វី?", searched=True, kq=["cambodia"], reply="phnompenh"),
            Turn("ចុះប្រទេសថៃវិញ", query=["thailand"]),
            Turn("ហេតុអ្វី?", asks=["ថៃ", "(follow-up from the user: why?)"]),  # the fake NLLB knows no resolved text
        ],
        None,
    ),
    "km nothing to continue asks": (
        [
            Turn("ពន្យល់បន្ថែម", kind="answer", searched=False, check=_ask_topic),
            Turn("តើរស្មីសំយោគជាអ្វី?", searched=True, kq=["photosynthesis"], reply="photosynthesis"),
            Turn("ហេតុអ្វី?", asks=["photosynthesis"], query=["photosynthesis"]),
        ],
        None,
    ),
    "km page from answer": (
        [
            Turn("តើចាវ៉ាជាអ្វី?", searched=True, kq=["java"], reply="java", pages=AUTO),
            Turn("ដាក់វាចូលក្នុងឯកសារ", kind="page", pages=AUTO, searched=False),
            Turn("ពន្យល់បន្ថែម", asks=["java"], query=["java"]),
        ],
        None,
    ),
    "km return by name": (
        [
            Turn("តើចាវ៉ាជាអ្វី?", searched=True, kq=["java"], reply="java"),
            Turn(
                "តើរស្មីសំយោគជាអ្វី?",
                searched=True,
                kq=["photosynthesis"],
                asks_not=["sun microsystems"],
                reply="photosynthesis",
            ),
            Turn("តើចាវ៉ាជាអ្វី?", query=["java"], asks_not=["chloroplast"], reply="java"),
            Turn("ហេតុអ្វី?", asks=["java"], query=["java"]),
        ],
        None,
    ),  # fmt: skip
    "km thanks then more": (
        [
            Turn("តើស្រូវដុះយ៉ាងដូចម្តេច?", searched=True, kq=["rice"], reply="rice"),
            Turn("អរគុណ", searched=False),
            Turn("ឧទាហរណ៍មួយទៀត", asks=["rice"], query=["rice"]),
        ],
        None,
    ),
    "km english follow-up in a khmer chat": (
        [
            Turn("តើភ្នំពេញជាអ្វី?", searched=True, kq=["phnom penh"], reply="phnompenh"),
            Turn("tell me more", asks=["phnom penh"], query=["phnom penh"]),
            Turn("why?", asks=["phnom penh"], query=["phnom penh"]),
        ],
        None,
    ),
}


def _assert_eq(a, b):
    assert a == b, (a, b)


def _assert_true(v):
    assert v, v


@pytest.mark.parametrize("name", list(EN_CHATS))
async def test_english_chats_stay_connected(live, web, nllb, name):
    turns, history = EN_CHATS[name]
    await _run(web, turns, history)


@pytest.mark.parametrize("name", list(KM_CHATS))
async def test_khmer_chats_stay_connected(live, web, nllb, name):
    turns, history = KM_CHATS[name]
    await _run(web, turns, history)


def test_thirty_chats():
    assert len(EN_CHATS) >= 20 and len(KM_CHATS) >= 10
    assert all(3 <= len(t) <= 6 or n.startswith("the owner's") for n, (t, _) in {**EN_CHATS, **KM_CHATS}.items())


async def test_the_state_block_after_a_topic_change_holds_no_old_facts(live, web, nllb):
    history = [
        {"role": "user", "content": "what is java programming"},
        {"role": "assistant", "content": ANSWERS["java"]},
    ]
    name, data = (await _events(_req("what is python", history)))[-1]
    prompt = "\n".join(m["content"] for m in data["messages"])
    assert name == "prepared" and "Sun Microsystems" not in prompt and "- Topic: what is java" not in prompt


async def test_the_state_block_on_a_follow_up(live, web, nllb):
    history = [
        {"role": "user", "content": "what is java programming"},
        {"role": "assistant", "content": ANSWERS["java"]},
    ]
    name, data = (await _events(_req("why?", history)))[-1]
    last = data["messages"][-1]["content"]
    assert "CONVERSATION SO FAR" in last and "- Topic: what is java programming" in last
    assert "- Last answer began: Java is a programming language released by Sun Microsystems in 1995." in last
    assert data["context"]["chatState"] == {"topic": "what is java programming", "page": False, "followUp": True}
