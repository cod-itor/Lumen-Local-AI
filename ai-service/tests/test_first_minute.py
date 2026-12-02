# ruff: noqa: F811 — the fixtures imported from test_features / test_web_default are used as parameters
"""What a normal user hits in the first minute (owner QA 2026-12-02, the everyday baseline run2 and live checks on
rules-075fc947895b). One block per item:

1  questions about Lumen get a fixed answer by code (app/harness/identity.py)
2  small talk gets one to three plain sentences (answer_format.small_talk)
3  an answer or an abstain, never both; study advice is not searched
4  short list items get their [n]; Khmer "tell me more" with ទៀត
5  source-talk shapes ("This date is mentioned in Source 3: …")
6  "translate to khmer: <text>" is translated by NLLB in code
a  a stated word / sentence count is a hard limit
b  a third language is removed; two values for one thing are named; video / social pages rank last
d  a page edit loses an invented sentence; stripped instruction lines are named in the notice
Fakes only: no model, no network, no database."""

from __future__ import annotations

import pytest

from app.harness import answer_format as AF
from app.harness import disagree, foreign, identity, router, source_labels
from app.harness import finalize as F
from app.harness import grounding as gv
from app.harness import translate_answer as TA
from tests.test_features import _events, isolated, live, rembg_home, up  # noqa: F401
from tests.test_web_default import _req, web  # noqa: F401

ABSTAIN = "I couldn't find this in the search results."


def _web_fin(content: str, sources: list[dict], *, attempt: int = 1, fmt: dict | None = None, **ctx) -> dict:
    return {
        "task": "MESSAGE",
        "attempt": attempt,
        "user": {"guardProfile": "STANDARD", "outputLanguage": "EN"},
        "provider": {"kind": "HOST"},
        "context": {"pipeline": "WEB", "answerLanguage": "English", "outputLanguage": "EN", "sources": sources,
                    "answerFormat": fmt or {}, **ctx},
        "output": {"content": content, "finishReason": "STOP"},
    }  # fmt: skip


def _chat_fin(content: str, *, attempt: int = 1, fmt: dict | None = None, **ctx) -> dict:
    req = _web_fin(content, [], attempt=attempt, fmt=fmt, **ctx)
    req["context"]["pipeline"] = "CHAT"
    return req


def _src(n: int, site: str, text: str, url: str | None = None) -> dict:
    return {"n": n, "kind": "WEB", "siteName": site, "title": site, "url": url or f"https://{site.lower()}.example/x",
            "chunkId": None, "text": text}  # fmt: skip


# ---------------------------------------------------------------- 1: identity


@pytest.mark.parametrize(
    ("msg", "kind"),
    [
        ("who made you", "MAKER"),
        ("Who made you?", "MAKER"),
        ("are you ChatGPT?", "MODEL"),
        ("are you llama", "MODEL"),
        ("what model are you using", "MODEL"),
        ("who are you", "WHO"),
        ("what can you do?", "CAPABILITIES"),
        ("can you speak khmer", "KHMER"),
        ("do you remember me", "MEMORY"),
        ("are you online", "ONLINE"),
        ("នរណាបង្កើតអ្នក", "MAKER"),
        ("អ្នកជានរណា", "WHO"),
        ("អ្នកចេះភាសាខ្មែរទេ", "KHMER"),
    ],
)
def test_questions_about_lumen_are_recognised(rules, msg, kind):
    assert identity.kind(msg, "", rules) == kind


@pytest.mark.parametrize(
    "msg", ["who made the eiffel tower", "what can you do with python", "are you sure?", "who are the khmer rouge"]
)
def test_other_questions_are_not_about_lumen(rules, msg):
    assert identity.kind(msg, "", rules) is None


def test_who_made_you_names_lumen_the_model_and_its_maker(rules):
    text = identity.text("MAKER", "EN", {"kind": "HOST", "model": "llama3.2:latest"}, {}, rules)
    assert text.startswith("I'm Lumen, a local AI learning assistant.")
    assert "llama3.2:latest" in text and "on the computer that runs Lumen" in text and "Meta" in text
    assert "Meta AI" not in text and "#" not in text
    assert 2 <= text.count(". ") + 1 <= 4


def test_an_unknown_model_maker_is_not_named(rules):
    text = identity.text("MODEL", "EN", {"kind": "BROWSER", "model": "my-own-model"}, {}, rules)
    assert "in your browser" in text and "its own maker" in text


def test_capabilities_follow_the_feature_flags(rules):
    off = identity.text("CAPABILITIES", "EN", {"kind": "HOST", "model": "llama3.2"}, {"images": False}, rules)
    on = identity.text("CAPABILITIES", "EN", {"kind": "HOST", "model": "llama3.2"}, {"images": True}, rules)
    img = str(rules.harness["identity"]["features"]["whenOn"]["images"]["EN"])
    assert img not in off and img in on


async def test_who_made_you_is_answered_without_a_model_call(live, web):
    req = _req("who made you")
    req["provider"]["model"] = "llama3.2:latest"
    events = await _events(req)
    name, data = events[-1]
    assert name == "answer" and not any(n == "prepared" for n, _ in events)
    assert "Meta" in data["content"] and "Lumen" in data["content"] and web["searched"] == 0
    assert data["context"]["identityAnswer"] == "MAKER" and data["sources"] == []


async def test_what_can_you_do_never_meets_the_leak_guard(live, web):
    events = await _events(_req("what can you do?"))
    name, data = events[-1]
    assert name == "answer" and data["context"]["identityAnswer"] == "CAPABILITIES"
    assert not any(e.get("action") in ("BLOCK", "REPLACE") for e in data["guardEvents"])


# ---------------------------------------------------------------- 2: small talk


@pytest.mark.parametrize("msg", ["tell me a joke", "i'm bored", "thanks!", "how are you", "hi"])
def test_small_talk_gets_the_short_plain_format(rules, msg):
    fmt = AF.small_talk(msg, msg, rules)
    assert fmt.get("smallTalk") and fmt.get("noHeadings") and "sentences" not in fmt and fmt.get("maxWords") >= 150


@pytest.mark.parametrize("msg", ["what is photosynthesis", "explain the french revolution", "tell me about angkor wat"])
def test_real_questions_are_not_small_talk(rules, msg):
    assert AF.small_talk(msg, msg, rules) == {}


async def test_a_joke_with_headings_comes_out_plain_and_whole(rules):
    fmt = {**rules.harness["answerFormat"]["smallTalk"]["format"], "smallTalk": True}
    long = (
        "## A joke\n\nWhy did the student eat his homework? Because the teacher said it was a piece of cake. "
        "I hope that made you smile. Here is another one. Why was the math book sad? It had too many problems."
    )
    res = await F.finalize(_chat_fin(long, fmt=fmt))
    assert res["status"] == "COMPLETED" and "#" not in res["content"]
    assert res["content"].endswith("It had too many problems.")


# ---------------------------------------------------------------- 3: answer or abstain, never both

STUDY = (
    "Studying in the morning suits many people because the mind is rested after sleep and there are fewer "
    "distractions. Studying at night works for others who focus better when it is quiet. The best time is the one "
    "you can keep every day."
)


def test_the_abstain_sentence_mixed_into_an_answer_is_removed(rules):
    talk = rules.patterns["grounding.abstainTalk"]
    out = gv.drop_abstain(f"{ABSTAIN}\n\n## Why\n{STUDY}", ABSTAIN, talk, 25)
    assert out == STUDY
    joined = gv.drop_abstain(f"I couldn’t find this in the search results, but {STUDY}", ABSTAIN, talk, 25)
    assert joined and joined.startswith("Studying in the morning") and "couldn" not in joined


def test_a_pure_abstain_stays_an_abstain(rules):
    talk = rules.patterns["grounding.abstainTalk"]
    text = f"{ABSTAIN} The question about the exact date is not present in the provided the sources."
    assert gv.drop_abstain(text, ABSTAIN, talk, 25) is None
    assert gv.drop_abstain(STUDY, ABSTAIN, talk, 25) is None  # no abstain sentence: nothing to do


async def test_finalize_keeps_the_answer_and_drops_the_abstain_sentence(rules):
    res = await F.finalize(_web_fin(f"{ABSTAIN}\n\n{STUDY}", [_src(1, "Wikipedia", "Sleep helps memory.")]))
    assert res["status"] == "COMPLETED" and "couldn't find" not in res["content"]


async def test_an_abstain_shows_only_the_abstain_sentence(rules):
    text = f"{ABSTAIN} The question about the exact date is not present in the provided the sources."
    res = await F.finalize(_web_fin(text, [_src(1, "Wikipedia", "Sleep helps memory.")]))
    assert res["status"] == "ABSTAINED" and res["content"].startswith(ABSTAIN)
    assert "not present" not in res["content"]


@pytest.mark.parametrize(
    "msg", ["which better study at night or morning", "is it better to study in the morning or at night?"]
)
def test_study_advice_is_not_searched(rules, msg):
    assert router.web_skip_reason(rules, [], [], [msg], False) == "NOT_NEEDED"


@pytest.mark.parametrize("msg", ["when is the best time to visit angkor wat", "which is better iphone or samsung"])
def test_factual_best_questions_still_search(rules, msg):
    assert router.web_skip_reason(rules, [], [], [msg], False) is None


# ---------------------------------------------------------------- 4: citations on short list items, Khmer more


async def test_a_list_of_short_items_gets_the_sources_numbers(rules):
    srcs = [
        _src(1, "A", "Renewable energy comes from solar energy, wind energy and hydropower."),
        _src(2, "B", "Biomass and geothermal energy are also renewable sources of energy."),
    ]
    text = "- Solar Energy\n- Wind Energy\n- Hydropower\n- Biomass\n- Geothermal Energy\n- Nuclear fusion"
    out, _rep = await gv.verify(text, srcs, {}, rules.harness["grounding"], ABSTAIN)
    assert out.split("\n") == [
        "- Solar Energy [1]", "- Wind Energy [1]", "- Hydropower [1]", "- Biomass [2]", "- Geothermal Energy [2]",
        "- Nuclear fusion",
    ]  # fmt: skip


async def test_list_items_are_left_alone_when_the_answer_already_cites(rules):
    srcs = [_src(1, "A", "Solar energy and wind energy are renewable.")]
    text = "Renewable sources include these [1]:\n\n- Solar Energy\n- Wind Energy"
    out, _ = await gv.verify(text, srcs, {}, rules.harness["grounding"], ABSTAIN)
    assert "- Solar Energy\n" in out


@pytest.mark.parametrize("msg", ["ប្រាប់បន្ថែមទៀត", "ប្រាប់បន្ថែម", "ពន្យល់បន្ថែមទៀតផង", "សូមប្រាប់ខ្ញុំបន្ថែម"])
def test_khmer_tell_me_more_is_a_follow_up(rules, msg):
    assert any(p.search(msg) for p in rules.patterns["web.search.moreAboutTopic"])


def test_khmer_what_about_x_builds_the_new_query(rules):
    from app.web import evidence as ev

    follow = ev.khmer_follow_up("ចុះប្រទេសថៃវិញ", "Go to Thailand.", rules)
    assert follow == "what about Thailand"
    assert ev.build_query(follow, "How many people does Cambodia have?", rules) == "How many people Thailand"


# ---------------------------------------------------------------- 5: source talk


@pytest.mark.parametrize(
    ("text", "want"),
    [
        (
            "The monument was built in 1958 [1]. This date is mentioned in Source 3: the monument was inaugurated "
            "on 9 November 1962.",
            "The monument was built in 1958 [1]. The monument was inaugurated on 9 November 1962 [3].",
        ),
        ("The Mekong is about 4,900 km long [1]. The information provided is based on the sources.",
         "The Mekong is about 4,900 km long [1]."),
        (
            "The Mekong is about 4,900 km long. This length is mentioned in the source [2], which reports that the "
            "river flows through six countries.",
            "The Mekong is about 4,900 km long. The river flows through six countries [2].",
        ),
    ],
)  # fmt: skip
def test_source_talk_shapes_are_removed(rules, text, want):
    st = rules.harness["style"]
    srcs = [_src(1, "Wikipedia", "x"), _src(2, "Facebook", "y"), _src(3, "Trip", "z")]
    out = source_labels.clean(text, st, rules.patterns["style.sourceNarration"], srcs)
    assert source_labels.drop_source_talk(out, rules.patterns, st, srcs) == want


# ---------------------------------------------------------------- 6: translate requests with their own text


@pytest.mark.parametrize(
    ("msg", "want"),
    [
        ("translate to khmer: I am going to school today.", ("KM", "I am going to school today.")),
        ("Translate into English: ខ្ញុំទៅសាលា", ("EN", "ខ្ញុំទៅសាលា")),
        ('can you translate "good morning" to khmer', ("KM", "good morning")),
        ("បកប្រែជាភាសាអង់គ្លេស៖ ខ្ញុំទៅសាលា", ("EN", "ខ្ញុំទៅសាលា")),
        ("translate to french: hello friend", ("French", "hello friend")),
    ],
)
def test_translate_requests_with_text(rules, msg, want):
    assert TA.text_request(msg, rules) == want


@pytest.mark.parametrize("msg", ["translate it to khmer", "how do you translate love to khmer?", "what is translation"])
def test_other_messages_are_not_text_translations(rules, msg):
    assert TA.text_request(msg, rules) is None


@pytest.fixture
def nllb(monkeypatch):
    from app.models import translator

    calls: list = []

    async def fake(text, src, tgt):
        calls.append((src, tgt, text))
        return "ខ្ញុំទៅសាលារៀនថ្ងៃនេះ។" if tgt == "KM" else "I go to school."

    monkeypatch.setattr(translator, "available", lambda: True)
    monkeypatch.setattr(translator, "translate_markdown", fake)
    return calls


async def test_translate_to_khmer_is_done_by_nllb_without_a_model_call(live, web, nllb):
    events = await _events(_req("translate to khmer: I am going to school today."))
    name, data = events[-1]
    assert name == "answer" and not any(n == "prepared" for n, _ in events)
    assert data["content"] == "ខ្ញុំទៅសាលារៀនថ្ងៃនេះ។" and data["sources"] == [] and web["searched"] == 0
    assert nllb[-1] == ("EN", "KM", "I am going to school today.")
    assert data["context"]["translatedText"] == {"from": "EN", "to": "KM"}


async def test_another_language_goes_to_the_model_with_a_note(live, web, nllb):
    name, data = (await _events(_req("translate to french: hello friend")))[-1]
    assert name == "prepared" and data["context"]["translateOther"] == "French"
    res = await F.finalize(_chat_fin("Bonjour mon ami.", translateOther="French"))
    assert res["content"].startswith("Bonjour mon ami.") and "French" in res["content"]


# ---------------------------------------------------------------- a: a stated count is a hard limit

LONG = (
    "Photosynthesis is how plants make food from sunlight [1]. They take in carbon dioxide and water and turn them "
    "into sugar and oxygen, which they release into the air [1]. This keeps life on Earth going."
)


def test_one_long_sentence_is_cut_within_the_limit_with_its_citation():
    s = (
        "Photosynthesis is the process, used by plants and algae, in which light energy is turned into chemical "
        "energy stored in sugar molecules for later use [1]."
    )
    out = AF.enforce(s, {"maxWords": 12})
    assert AF.count_words(out) <= 12 and out.endswith("[1].")


async def test_over_the_count_asks_once_then_cuts(rules):
    first = await F.finalize(_chat_fin(LONG, fmt={"maxWords": 20}))
    assert first["status"] == "SCHEMA_INVALID" and "20 words" in first["errors"][0]
    last = await F.finalize(_chat_fin(LONG, attempt=2, fmt={"maxWords": 20}))
    assert last["status"] == "COMPLETED" and AF.count_words(last["content"]) <= 20


async def test_too_many_sentences_ask_once(rules):
    res = await F.finalize(_chat_fin(LONG, fmt={"sentences": 2}))
    assert res["status"] == "SCHEMA_INVALID"
    ok = await F.finalize(_chat_fin("Plants make food from light. They release oxygen.", fmt={"sentences": 2}))
    assert ok["status"] == "COMPLETED"


async def test_auto_citations_never_push_a_web_answer_over_the_limit(rules):
    srcs = [_src(1, "A", "Plants make food from sunlight in their leaves using light energy.")]
    text = "Plants make food from sunlight in their leaves using light energy and a green pigment."
    res = await F.finalize(_web_fin(text, srcs, attempt=2, fmt={"maxWords": 15}))
    assert res["status"] == "COMPLETED" and AF.count_words(res["content"].split("\n\n_")[0]) <= 15


def test_small_talk_is_cut_by_code_not_asked_again(rules):
    assert AF.unmet_count(LONG * 4, {"maxWords": 20, "smallTalk": True}, rules) == []


# ---------------------------------------------------------------- b: third language, two values, source quality


@pytest.mark.parametrize(
    "s",
    [
        "El monumento de la Independencia mide 20 metros de altura y fue construido en 1958.",
        "Le monument est situé au centre de Phnom Penh, dans un rond-point.",
    ],
)
def test_a_third_language_sentence_is_found(rules, s):
    assert foreign.is_foreign(s, rules)


@pytest.mark.parametrize(
    "s",
    [
        "The Independence Monument is 37 metres tall and was built in 1958 [1].",
        "La Niña and El Niño are climate patterns in the Pacific Ocean that affect weather.",
        "Phnom Penh Kampong Cham Siem Reap Battambang Kampot Kep",
        "ប្រាសាទអង្គរវត្តត្រូវបានសាងសង់នៅសតវត្សទី១២។",
    ],
)
def test_english_names_and_khmer_are_not_foreign(rules, s):
    assert not foreign.is_foreign(s, rules)


def test_foreign_sentences_leave_the_answer_and_the_source(rules):
    answer = "The monument is 37 m tall [1]. El monumento mide 20 metros de altura según la fuente [1]."
    assert foreign.drop_from_answer(answer, rules) == "The monument is 37 m tall [1]."
    mixed = (
        "The Independence Monument stands in the centre of Phnom Penh and was designed by Vann Molyvann to mark "
        "independence from France in 1953. It is shaped like a lotus stupa and is lit at night on holidays. "
        "El monumento mide 20 metros de altura y fue construido en 1958."
    )
    left = foreign.usable(mixed, rules)
    assert left and "monumento" not in left and "Vann Molyvann" in left
    assert foreign.usable("El monumento mide 20 metros de altura y fue construido en 1958 por el rey.", rules) is None


def test_one_source_with_two_heights_is_named(rules):
    srcs = [_src(1, "Wikipedia", "The Independence Monument in Phnom Penh stands 37 metres tall. Some guides say the "
                                 "Independence Monument stands 20 metres tall.")]  # fmt: skip
    (line,) = disagree.lines("The Independence Monument stands 37 metres tall [1].", srcs, rules)
    assert "Wikipedia [1] gives both 37 metres and 20 metres" in line


def test_an_answer_with_two_heights_is_named(rules):
    answer = (
        "The Independence Monument stands 37 metres tall [1]. Other reports say the Independence Monument stands "
        "20 metres tall."
    )
    (line,) = disagree.lines(answer, [_src(1, "W", "x")], rules)
    assert "two different values for the same thing, 37 metres and 20 metres" in line
    assert disagree.strip(f"{answer}\n\n{line}", rules).strip() == answer


@pytest.mark.parametrize(
    "answer",
    [
        "The Independence Monument stands 37 metres tall [1]. Its base is 20 metres wide [1].",
        "Angkor Wat was started in 1113 and finished in 1150 [1]. Angkor Wat covers 162 hectares [1].",
    ],
)
def test_different_things_are_not_named(rules, answer):
    srcs = [_src(1, "W", "The Independence Monument stands 37 metres tall. Its base is 20 metres wide. Angkor Wat was "
                         "started in 1113 and finished in 1150. It covers 162 hectares.")]  # fmt: skip
    assert disagree.find(answer, srcs, rules) == []


@pytest.mark.parametrize(
    "url",
    ["https://www.youtube.com/watch?v=1", "https://youtu.be/x", "https://www.facebook.com/v/1", "https://trip.com/a",
     "https://www.reddit.com/r/x", "https://www.tiktok.com/@a"],
)  # fmt: skip
def test_video_social_and_trip_sites_are_low(rules, url):
    from app.web import trust

    assert trust.level(url, rules) == "LOW"


def test_low_pages_are_not_read_while_better_pages_are_there(rules):
    from app.web.evidence import pick_pages

    res = [
        {"url": "https://www.youtube.com/watch?v=1", "title": "Video"},
        {"url": "https://www.facebook.com/p/1", "title": "Post"},
        {"url": "https://en.wikipedia.org/wiki/Mekong", "title": "Mekong"},
        {"url": "https://www.britannica.com/place/Mekong-River", "title": "Mekong River"},
        {"url": "https://mrcmekong.org/about", "title": "About"},
    ]
    picked = [p["url"] for p in pick_pages(res, rules)]
    assert "https://www.youtube.com/watch?v=1" not in picked and "https://en.wikipedia.org/wiki/Mekong" in picked
    only_low = pick_pages(res[:2], rules)
    assert len(only_low) == 2  # nothing better: they are still read


@pytest.mark.parametrize(
    "q", ["how tall is the Independence Monument in Phnom Penh", "how long is the Mekong river", "height of Bokor"]
)
def test_measurement_questions_ask_wikipedia(rules, q):
    assert any(p.search(q) for p in rules.patterns["web.wikipedia.patterns"])
