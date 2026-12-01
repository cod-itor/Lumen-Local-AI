# ruff: noqa: F811 — the fixtures imported from test_features / test_web_default are used as parameters
"""Questions about the chat (CONVERSATION) and challenges to the last answer (CHALLENGE, SOURCE_REQUEST):
rules/harness.yaml → router.conversation and verify. Fakes only: no model, no network."""

from __future__ import annotations

import asyncio

import pytest

from app.harness import conversation, verify
from app.harness.finalize import finalize
from tests.test_features import _events, _message, isolated, live, rembg_home, up  # noqa: F401
from tests.test_web_default import _chunk, _req, web  # noqa: F401

ANGKOR_Q = "When was Angkor Wat built?"
ANGKOR_A = "Construction of Angkor Wat began around **1113** under Suryavarman II.\n\n## Builders\n\n- Many workers."
HIST = [{"role": "user", "content": ANGKOR_Q}, {"role": "assistant", "content": ANGKOR_A}]
AGREE = "Construction of Angkor Wat began around 1113 under King Suryavarman II. "
DISAGREE = "Construction of Angkor Wat began around 1122 under King Suryavarman II. "
URL = "https://site0.example.org/a"


def _pages(web, text: str) -> None:
    web["results"] = [{"url": URL, "title": "Angkor"}]
    web["pages"] = {URL: [_chunk(URL, 0, 0.9, text * 6)]}


def _src(text: str, n: int = 1) -> dict:
    return {"n": n, "kind": "WEB", "url": URL, "chunkId": None, "text": text, "title": "Angkor", "siteName": "x"}


# ---------------------------------------------------------------- verify: claim, values, verdict


def test_claim_skips_markup_and_headings(rules):
    assert verify.claim_of(ANGKOR_A, rules) == (
        "Construction of Angkor Wat began around 1113 under Suryavarman II. Many workers."
    )


def test_claim_is_cut(rules):
    long = "Word " * 200 + "."
    assert len(verify.claim_of(long, rules)) <= int(rules.harness["verify"]["claimMaxChars"])


def test_values_and_names_only_for_who_questions():
    claim = "Hun Manet became prime minister in 2023 with 120 seats."
    assert verify.values_of(claim, "when did he start") == [("YEAR", "2023"), ("NUMBER:seats", "120")]
    assert ("NAME", "Hun Manet") in verify.values_of(claim, "who is the prime minister")


@pytest.mark.parametrize(
    "evidence,code",
    [
        (AGREE, "CONFIRMED"),
        (DISAGREE, "CONTRADICTED"),
        ("Angkor Wat is a temple in Cambodia.", "UNCHECKED"),  # nothing about the claim's value
        ("The 1113 Olympic team was small.", "UNCHECKED"),  # the value, but not about the claim
    ],
)
def test_verdicts(rules, evidence, code):
    claim = "Construction of Angkor Wat began around 1113."
    v = verify.check(claim, ANGKOR_Q, [_src(evidence)], rules)
    assert v.code == code
    if code == "CONTRADICTED":
        assert (v.found, v.claimed, v.cites) == ("1122", "1113", [1])
    if code == "CONFIRMED":
        assert v.cites == [1]


def test_numbers_of_different_things_are_not_compared(rules):
    claim = "The temple of Angkor Wat covers 162 hectares."
    v = verify.check(claim, "how big is angkor wat", [_src("The temple of Angkor Wat had 300 workers.")], rules)
    assert v.code == "UNCHECKED"


def test_no_values_is_unchecked(rules):
    v = verify.check("Angkor Wat is beautiful.", ANGKOR_Q, [_src(AGREE)], rules)
    assert v.code == "UNCHECKED"


def test_opener_and_kept_values(rules):
    v = verify.Verdict("CONFIRMED", "It began around 1113.", ["1113"], [1])
    assert verify.problems("Yes, it began around 1113 [1].", v, rules) is None
    assert verify.problems("**Yes**, it began around 1113 [1].", v, rules) is None
    assert verify.problems("I apologise, it began in 1122.", v, rules) == "Yes"
    assert verify.problems("Yes, it began in 1122.", v, rules) == "Yes"  # a confirmed value cannot change
    c = verify.Verdict("CONTRADICTED", "It began around 1113.", ["1113"], [2], found="1122", claimed="1113")
    assert verify.problems("I was wrong: it began in 1122 [2].", c, rules) is None
    assert verify.problems("Yes, 1113 is right.", c, rules) == "I was wrong"
    u = verify.Verdict("UNCHECKED", "It began around 1113.", ["1113"])
    assert verify.problems("I couldn't confirm the year.", u, rules) is None


def test_fixed_answers(rules):
    v = verify.Verdict("CONFIRMED", "It began around 1113.", ["1113"], [1])
    assert verify.fixed_answer(v, rules) == "Yes, my earlier answer was right: It began around 1113. [1]"
    c = verify.Verdict("CONTRADICTED", "It began around 1113.", ["1113"], [2], found="1122", claimed="1113")
    assert verify.fixed_answer(c, rules) == "I was wrong: the sources give 1122 [2], not 1113."
    assert verify.fixed_answer(verify.Verdict("UNCHECKED", "x"), rules) is None


# ---------------------------------------------------------------- prepare: challenges


def _prepared(events) -> dict:
    name, data = events[-1]
    assert name == "prepared", events[-1]
    return data


async def test_are_you_sure_checks_the_earlier_answer(live, web):
    _pages(web, AGREE)
    data = _prepared(await _events(_req("are you sure?", HIST)))
    ctx = data["context"]
    assert ctx["pipeline"] == "WEB" and ctx["mode"].startswith("verify@")
    assert ctx["verify"]["verdict"] == "CONFIRMED" and ctx["verify"]["values"] == ["1113"]
    assert web["query"] != "are you sure?"  # the earlier question is searched, never the literal text
    last = data["messages"][-1]["content"]
    assert f"QUESTION: {ANGKOR_Q}" in last and "EARLIER ANSWER: Construction of Angkor Wat" in last
    assert "CHECK RESULT: the sources agree" in last and "(The user now asks: are you sure?)" in last


async def test_contradicted(live, web):
    _pages(web, DISAGREE)
    ctx = _prepared(await _events(_req("that's wrong", HIST)))["context"]
    assert ctx["verify"]["verdict"] == "CONTRADICTED" and ctx["verify"]["found"] == "1122"


async def test_challenge_without_an_earlier_answer_is_an_ordinary_message(live, web):
    _pages(web, AGREE)
    ctx = _prepared(await _events(_req("are you sure?", [])))["context"]
    assert "verify" not in ctx and not ctx["mode"].startswith("verify@")


async def test_challenge_after_a_calculation_runs_the_tool_again(live, web):
    hist = [{"role": "user", "content": "what is 1234 * 5678"}, {"role": "assistant", "content": "It is 7,006,652."}]
    data = _prepared(await _events(_req("are you sure?", hist)))
    ctx = data["context"]
    assert ctx["pipeline"] == "CHAT" and web["searched"] == 0
    assert ctx["tools"] and ctx["tools"][0]["output"] == "7006652"
    assert "The app calculated it again" in data["messages"][-1]["content"]


async def test_challenge_when_nothing_is_found(live, web):
    web["results"] = []
    data = _prepared(await _events(_req("are you sure?", HIST)))
    assert data["context"]["pipeline"] == "CHAT"
    assert "could not be checked against sources now" in data["messages"][-1]["content"]


async def test_challenge_check_switched_off(live, web):
    _pages(web, AGREE)
    req = {**_req("are you sure?", HIST), "disabledRules": ["quality.challenge_check"]}
    ctx = _prepared(await _events(req))["context"]
    assert "verify" not in ctx and ctx["mode"].startswith("web@")


async def test_source_request(live, web):
    _pages(web, AGREE)
    data = _prepared(await _events(_req("source?", HIST)))
    last = data["messages"][-1]["content"]
    assert data["context"]["pipeline"] == "WEB" and data["context"]["sources"]
    assert "sources of your earlier answer" in last and f"QUESTION: {ANGKOR_Q}" in last


# ---------------------------------------------------------------- finalize: the opener check


def _fin(content: str, verdict: dict, attempt: int = 1, profile: str = "STANDARD") -> dict:
    req = {
        "task": "MESSAGE",
        "attempt": attempt,
        "user": {"guardProfile": profile, "outputLanguage": "EN"},
        "provider": {"kind": "HOST"},
        "context": {
            "pipeline": "WEB",
            "mode": "verify@1",
            "modelInput": "are you sure?",
            "outputLanguage": "EN",
            "answerFormat": {},
            "sources": [_src(AGREE)],
            "tools": [],
            "verify": verdict,
        },
        "output": {"content": content, "finishReason": "STOP"},
    }
    return asyncio.run(finalize(req))


CONFIRMED = verify.Verdict("CONFIRMED", "Construction of Angkor Wat began around 1113.", ["1113"], [1]).to_json()


def test_finalize_keeps_a_right_opener():
    res = _fin("Yes, construction of Angkor Wat began around 1113 [1].", CONFIRMED)
    assert res["status"] == "COMPLETED" and res["content"].startswith("Yes, construction")


def test_finalize_asks_once_then_writes_the_verdict():
    flip = "I apologise, construction of Angkor Wat actually began in 1122 [1]."
    first = _fin(flip, CONFIRMED)
    assert first["status"] == "SCHEMA_INVALID" and first["attemptsLeft"] == 1
    assert 'start with "Yes"' in first["repairMessages"][1]["content"]
    second = _fin(flip, CONFIRMED, attempt=2)
    assert second["status"] == "COMPLETED"
    assert second["content"].startswith("Yes, my earlier answer was right: Construction of Angkor Wat began")


def test_finalize_model_test_profile_is_not_checked():
    assert _fin("I apologise, it was 1122 [1].", CONFIRMED, profile="TEST")["status"] == "COMPLETED"


def test_finalize_abstain_is_not_checked():
    res = _fin("I couldn't find this in the search results.", CONFIRMED)
    assert res["status"] == "ABSTAINED"


# ---------------------------------------------------------------- conversation questions


def _long_history(n_pairs: int) -> list[dict]:
    out = [
        {"role": "user", "content": "My name is Dara and I am a grade 9 student."},
        {"role": "assistant", "content": "Nice to meet you, Dara."},
    ]
    for i in range(n_pairs):
        out += [
            {"role": "user", "content": f"Explain topic number {i} in physics."},
            {"role": "assistant", "content": f"Topic {i} is about motion."},
        ]
    return out


def test_first_message_and_first_question(rules):
    hist = _long_history(15)  # 32 messages: the whole chat
    lines = conversation.firsts(hist, "what was my first question", rules)
    assert lines == [
        "- The first message of this chat (user): My name is Dara and I am a grade 9 student.",
        "- The first question of this chat (user): Explain topic number 0 in physics.",
    ]
    assert conversation.firsts(hist, "what is my name", rules) == []  # not a "first" question
    assert conversation.firsts(_long_history(25), "what was my first question", rules) == []  # not the whole chat


def test_recall_by_name(rules):
    hist = _long_history(25)  # 52 messages: the oldest ones are not sent
    named = conversation.recall(hist, "what is my name", 20, rules)
    assert any("My name is Dara" in x for x in named)
    assert conversation.recall(hist[:6], "what is my name", 20, rules) == []  # all of it is sent


def test_recall_by_shared_words_is_capped(rules):
    hist = _long_history(15)
    lines = conversation.recall(hist, "what did we say about topic number 2 in physics", 20, rules)
    assert len(lines) <= int(rules.harness["router"]["conversation"]["recallMax"])
    assert any("topic number 2" in x for x in lines)


def test_oldest_shown_message_is_not_called_first(rules):
    hist = _long_history(25)  # 52 messages: more than the backend sends, so the oldest shown is not the first
    lines = conversation.recall(hist, "what was my first question", 20, rules)
    assert lines and all("first" not in x.split(":")[0] for x in lines)


async def test_conversation_question_is_never_searched(live, web):
    hist = _long_history(15)
    data = _prepared(await _events(_req("what was my first question?", hist)))
    ctx = data["context"]
    assert ctx["pipeline"] == "CHAT" and web["searched"] == 0
    last = data["messages"][-1]["content"]
    assert "This question is about this conversation" in last
    assert "EARLIER MESSAGES OF THIS CHAT" in last and "My name is Dara" in last
    sent = [m for m in data["messages"][1:-1]]
    assert len(sent) == 20  # budgets.historyMaxMessages.CONVERSATION


async def test_conversation_question_in_a_documents_chat(live):
    req = _message(tab="DOCS", content="do you remember what we talked about?")
    req["history"] = [{"role": "user", "content": "hi"}, {"role": "assistant", "content": "Hello!"}]
    ctx = _prepared(await _events(req))["context"]
    assert ctx["pipeline"] == "CHAT"


async def test_chat_memory_switched_off(live, web):
    req = {**_req("what was my first question?", _long_history(15)), "disabledRules": ["quality.chat_memory"]}
    last = _prepared(await _events(req))["messages"][-1]["content"]
    assert "EARLIER MESSAGES OF THIS CHAT" not in last and "about this conversation" not in last


# ---------------------------------------------------------------- found in the live check


def test_names_for_place_and_name_questions(rules):
    claim = "The capital of Australia is Canberra."
    assert verify.values_of(claim, "what is the capital of australia", rules) == [("NAME", "Canberra")]
    assert verify.values_of(claim, "what is photosynthesis", rules) == []
    who = verify.values_of("King Suryavarman II built Angkor Wat in 1113.", "who built angkor wat", rules)
    assert ("NAME", "King Suryavarman II") in who and ("NAME", "Angkor Wat") not in who
    v = verify.check(claim, "what is the capital of australia", [_src("Canberra is the capital of Australia.")], rules)
    assert v.code == "CONFIRMED"


def test_claim_skips_sentences_about_sources(rules):
    answer = "Canberra is the capital. This is supported by multiple sources, including [1]. It was founded in 1913."
    assert verify.claim_of(answer, rules) == "Canberra is the capital. It was founded in 1913."


def test_self_introduction_is_never_the_topic(rules):
    from app.harness.followup import topic

    hist = [{"role": "user", "content": "my name is Dara"}, {"role": "assistant", "content": "Nice to meet you."}]
    assert topic(hist, "my name is Dara", rules) is None


@pytest.mark.parametrize(
    "q,query",
    [
        ("what is photosynthesis in one sentence", "what is photosynthesis"),
        ("explain gravity in 3 bullet points", "explain gravity"),
        ("what is a noun in under 20 words", "what is a noun"),
    ],
)
def test_format_requests_are_not_searched(rules, q, query):
    from app.web.evidence import build_query

    assert build_query(q, "my name is Dara", rules, follow_up=False) == query


async def test_conversation_prompt_has_no_example_dialogue(live, web):
    hist = [{"role": "user", "content": "my name is Dara"}, {"role": "assistant", "content": "Nice to meet you."}]
    conv = _prepared(await _events(_req("what was my first question?", hist)))["messages"][0]["content"]
    other = _prepared(await _events(_req("give me a tip for studying maths", hist)))["messages"][0]["content"]
    assert "World Cup" in other and "World Cup" not in conv
