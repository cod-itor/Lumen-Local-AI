# ruff: noqa: F811 — the fixtures imported from test_features / test_web_default are used as parameters
"""Live check 2026-12-02 (rules-2c30e28a5ab5, live6): A number questions with disagreeing sources get a factual core
built by code (app/harness/measure.py); B "make it shorter" right after "in khmer" stays in Khmer."""

from __future__ import annotations

import pytest

from tests.test_features import _events, isolated, live, rembg_home, up  # noqa: F401
from tests.test_owner_language_and_document import ANSWER, HISTORY, PREV, _r, nllb  # noqa: F401
from tests.test_web_default import web  # noqa: F401

# ---------------------------------------------------------------- B


@pytest.mark.parametrize(("chip", "lang"), [("make it shorter", "KM"), ("make it simpler", "KM")])
async def test_a_rewrite_after_in_khmer_stays_khmer(live, web, nllb, chip, lang):
    history = [*HISTORY, {"role": "user", "content": "in khmer"}, {"role": "assistant", "content": ANSWER}]
    req = _r(chip, history)
    req["previousUserMessage"] = "in khmer"
    name, data = (await _events(req))[-1]
    assert name == "prepared" and data["context"]["outputLanguage"] == lang
    last = data["messages"][-1]["content"]
    assert ANSWER.split(" [")[0][:40] in last  # the model rewrites the English original; finalize translates it


async def test_a_rewrite_after_in_english_stays_english(live, web, nllb):
    history = [*HISTORY, {"role": "user", "content": "in english"}, {"role": "assistant", "content": ANSWER}]
    req = _r("make it shorter", history)
    req["previousUserMessage"] = "in english"
    assert (await _events(req))[-1][1]["context"]["outputLanguage"] == "EN"


async def test_a_new_question_after_in_khmer_follows_its_own_language(live, web, nllb):
    history = [*HISTORY, {"role": "user", "content": "in khmer"}, {"role": "assistant", "content": ANSWER}]
    req = _r("what is python", history)
    req["previousUserMessage"] = "in khmer"
    assert (await _events(req))[-1][1]["context"]["outputLanguage"] == "EN"


async def test_a_rewrite_that_names_a_language_wins(live, web, nllb):
    history = [*HISTORY, {"role": "user", "content": "in khmer"}, {"role": "assistant", "content": ANSWER}]
    req = _r("make it shorter, answer in english", history)
    req["previousUserMessage"] = "in khmer"
    assert (await _events(req))[-1][1]["context"]["outputLanguage"] == "EN"


# ---------------------------------------------------------------- A: one measurable fact, written by code


def _src(n, site, text, trust):
    return {"n": n, "kind": "WEB", "siteName": site, "title": site, "url": f"https://{site}/x", "chunkId": None,
            "text": text, "trust": trust}  # fmt: skip


MEKONG = [
    _src(1, "Wikipedia", "The Mekong is a trans-boundary river in East Asia and Southeast Asia. It is the world's "
         "twelfth-longest river and the third-longest in Asia with an estimated length of 4,909 km (3,050 mi) and a "
         "drainage area of 795,000 km2.", "HIGH"),
    _src(2, "mapcarta.com", "The Mekong River is 4,909 km long and drains an area of 795,000 square kilometres.",
         "NEUTRAL"),
    _src(3, "atlas.co", "The Mekong River is approximately 4,350 kilometers long and flows through six countries.",
         "NEUTRAL"),
    _src(4, "hobomaps", "The Mekong river stretches some 4,900 km from the Tibetan Plateau to the South China Sea.",
         "NEUTRAL"),
]  # fmt: skip
MEKONG_LIVE = (
    "The Mekong River is approximately 4,909 kilometers long [3]. This length is reported by multiple sources, "
    "including [1] from mapcarta.com and [3] from atlas.co. Both sources provide the same estimated length, with [3] "
    "stating it as 'approximately 4,350 kilometers'. This information is current up to 2026 [5]. The river flows "
    "through six countries in Southeast Asia [3]."
)
MONUMENT = [
    _src(1, "agatetravel.com", "Independence Monument Phnom Penh. Built in 1958, the monument stands 121 ft tall in "
         "the shape of a lotus-shaped stupa. The base is 20 meters wide and surrounded by fountains.", "NEUTRAL"),
    _src(2, "en.wikipedia.org", "The Independence Monument in Phnom Penh was built in 1958 to memorialize Cambodia's "
         "independence from France in 1953. It stands 37 metres (121 ft) tall.", "HIGH"),
    _src(3, "visitlocaltravel.com", "The Independence Monument is a 37 metre high tower in the centre of Phnom Penh.",
         "NEUTRAL"),
    _src(4, "travellingcamera.com", "The Independence Monument sits at the intersection of Norodom and Sihanouk "
         "Boulevards.", "NEUTRAL"),
]  # fmt: skip
MONUMENT_LIVE = (
    "The Independence Monument stands 37 metres tall [3]. This height is reported by multiple sources, including "
    "agatetravel.com [1], travellingcamera.com [2], and visitlocaltravel.com [3]. All of these sources agree on the "
    "height of the monument. It was built in 1958 to celebrate independence from France [2]."
)


def _fin(content, sources, question, rules):
    from app.harness import measure

    return {"task": "MESSAGE", "attempt": 2, "user": {"guardProfile": "STANDARD"},
            "context": {"pipeline": "WEB", "answerLanguage": "English", "outputLanguage": "EN", "sources": sources,
                        "measure": measure.question(question, question, rules)},
            "output": {"content": content, "finishReason": "STOP"}}  # fmt: skip


@pytest.mark.parametrize(
    ("q", "want"),
    [
        ("how long is the mekong river", {"quantity": "length", "subject": "the mekong river"}),
        ("How tall is the Independence Monument?", {"quantity": "height", "subject": "the Independence Monument"}),
        ("how far is siem reap from phnom penh", {"quantity": "distance", "subject": "siem reap",
                                                  "other": "phnom penh"}),
        ("when was angkor wat built", {"quantity": "year", "subject": "angkor wat", "verb": "built"}),
        ("what is the population of cambodia", {"quantity": "population", "subject": "cambodia"}),
        ("how many provinces does cambodia have", {"quantity": "count", "noun": "provinces", "subject": "cambodia"}),
        ("វិមានឯករាជ្យខ្ពស់ប៉ុន្មាន?", {"quantity": "height"}),
    ],
)  # fmt: skip
def test_measurable_questions(rules, q, want):
    from app.harness import measure

    assert {k: v for k, v in (measure.question(q, q, rules) or {}).items() if k != "template"} == want


@pytest.mark.parametrize("q", ["how long does it take to learn python", "how are you", "what is photosynthesis"])
def test_other_questions_are_not_measurable(rules, q):
    from app.harness import measure

    assert measure.question(q, q, rules) is None


async def test_the_mekong_headline_has_the_reference_value_with_its_own_sources(rules):
    from app.harness import finalize as F

    res = await F.finalize(_fin(MEKONG_LIVE, MEKONG, "how long is the mekong river", rules))
    out = res["content"]
    assert res["status"] == "COMPLETED" and res["grounding"]["level"] == "GROUNDED"
    assert out.startswith("The Mekong River is 4,909 km long [1, 2].")
    assert "The river flows through six countries in Southeast Asia [3]." in out
    for bad in ("[3] from atlas", "multiple sources", "Both sources", "current up to", "[5]", "Check this"):
        assert bad not in out
    assert "_Other sources give a different value: atlas.co [3] gives 4,350 kilometers._" in out
    assert "Sources differ" not in out  # 4,900 (hobomaps) is the same value as 4,909


async def test_the_monument_headline_and_a_base_width_is_not_its_height(rules):
    from app.harness import finalize as F

    res = await F.finalize(_fin(MONUMENT_LIVE, MONUMENT, "how tall is the independence monument", rules))
    out = res["content"]
    assert res["status"] == "COMPLETED" and res["grounding"]["level"] == "GROUNDED"
    assert out.startswith("The Independence Monument is 37 metres tall [2, 3].")
    assert "It was built in 1958 to celebrate independence from France [2]." in out
    for bad in (
        "agatetravel.com",
        "travellingcamera",
        "All of these sources",
        "20 meter",
        "Sources differ",
        "Check this",
        "Other sources",
    ):
        assert bad not in out  # 121 ft = 37 m agree; the 20 m base is not the height


def test_feet_and_metres_are_one_value(rules):
    from app.harness import measure

    found = measure.candidates(MONUMENT, measure.question("how tall is the independence monument", "", rules), rules)
    assert {v.n: v.shown for v in found} == {1: "121 ft", 2: "37 metres", 3: "37 metre"}
    (group,) = measure.groups(found, {2: "HIGH"}, rules)
    assert group[0].n == 2


def test_the_most_sources_win_without_a_reference_source(rules):
    from app.harness import measure

    vals = [measure.Value(1, 10.0, "10 m"), measure.Value(2, 12.0, "12 m"), measure.Value(3, 12.0, "12 m")]
    assert [v.n for v in measure.groups(vals, {}, rules)[0]] == [2, 3]


def test_history_never_carries_the_other_values_line(rules):
    from app.features import strip_translation_notes
    from app.harness import measure

    core = measure.Core("The Mekong River is 4,909 km long [1].", [measure.Value(3, 4350000.0, "4,350 km")], [1])
    line = measure.other_line(core, MEKONG, rules)
    assert strip_translation_notes(f"{core.text}\n\n{line}").strip() == core.text


async def test_no_value_in_the_sources_leaves_the_answer_to_the_model(rules):
    from app.harness import finalize as F

    srcs = [_src(1, "Wikipedia", "The Mekong is a long river in Southeast Asia that feeds millions.", "HIGH")]
    res = await F.finalize(_fin("The Mekong is very long [1].", srcs, "how long is the mekong river", rules))
    assert res["content"].startswith("The Mekong is very long [1].")


def test_the_year_from_the_reference_source_leads(rules):
    from app.harness import measure

    srcs = [
        _src(1, "Wikipedia", "Angkor Wat was built by King Suryavarman II in the early 12th century, starting around "
             "1113. It was restored in 1992.", "HIGH"),
        _src(2, "B", "Construction of Angkor Wat began in 1122 under Suryavarman II.", "NEUTRAL"),
    ]  # fmt: skip
    q = "when was angkor wat built"
    core = measure.build("Angkor Wat is a temple complex.", measure.question(q, q, rules), srcs, rules)
    assert core.text.startswith("Angkor Wat was built in 1113 [1].")
    assert "B [2] gives 1122" in measure.other_line(core, srcs, rules)


def test_a_khmer_question_without_an_english_subject_gets_a_plain_headline(rules):
    from app.harness import measure

    info = measure.question("វិមានឯករាជ្យខ្ពស់ប៉ុន្មាន?", "វិមានឯករាជ្យខ្ពស់ប៉ុន្មាន?", rules)
    core = measure.build("x", info, [_src(1, "W", "The monument stands 37 metres tall.", "HIGH")], rules)
    assert core.text.startswith("The height is 37 metres [1].")


# ---------------------------------------------------------------- the other-values line (live 2026-12-02, rules-8d0e)

MONUMENT_READ = [  # agatetravel's page as it was read: the 37-metre sentence and a "20 meter" one
    _src(1, "agatetravel.com", "Structure of the Independence Monument. This 37-metre (121 ft.) tall monument has the "
         "shape of a lotus. The height of the renowned monument is 20 meter (66 ft.).", "NEUTRAL"),
    _src(2, "en.wikipedia.org", "The Independence Monument in Phnom Penh stands 37 metres (121 ft) tall.", "HIGH"),
    _src(5, "2weekbackpack.com", "Phnom Penh has a 20 meter red stone monument in a park.", "NEUTRAL"),
]  # fmt: skip


def test_a_source_that_also_gives_the_headline_value_is_never_an_other_value(rules):
    from app.harness import measure

    q = "how tall is the independence monument"
    core = measure.build("x", measure.question(q, q, rules), MONUMENT_READ, rules)
    assert core.text.startswith("The Independence Monument is 37 metres tall [1, 2].")
    assert core.other == [] and measure.other_line(core, MONUMENT_READ, rules) is None


def test_another_unit_is_shown_in_the_headline_unit(rules):
    from app.harness import measure

    srcs = [*MEKONG[:2], _src(3, "rivers.example", "The Mekong River is about 2,500 miles long.", "NEUTRAL")]
    q = "how long is the mekong river"
    core = measure.build("x", measure.question(q, q, rules), srcs, rules)
    line = measure.other_line(core, srcs, rules)
    assert "rivers.example [3] gives about 4,000 km (2,500 miles)" in line
