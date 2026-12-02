"""Answer defects found on the live check of rules-92844a86ab42: "⁇" in Khmer answers (characters NLLB cannot
encode), "12th century" translated as "12th decade", an invented "reported on <date>", and "(according to Source 4)"
left in the answer. Fakes, plus NLLB's own tokenizer when its files are installed (never the translation model)."""

from __future__ import annotations

import pytest

from app.harness import source_dates, source_labels
from app.models import translator
from tests.test_features import _finalize

# Checked with NLLB-200's SentencePiece model (2026-12-02): these decode as "⁇"; "×²³°≈→≤≥±…•€½√" are known.
UNKNOWN_TO_NLLB = ["–", "—", "‘", "’", "“", "”"]


def _tokenizer():
    from app.config import get_settings

    path = get_settings().translation_model_dir / "sentencepiece.bpe.model"
    if not path.exists():
        pytest.skip("NLLB tokenizer not installed")
    import sentencepiece as spm

    return spm.SentencePieceProcessor(model_file=str(path))


# ---------------------------------------------------------------- 1. "⁇"


def test_the_recorded_characters_are_the_ones_nllb_cannot_encode():
    sp = _tokenizer()
    for ch in UNKNOWN_TO_NLLB:
        assert sp.unk_id() in sp.encode(ch), ch
    for ch in "×²°≈→":
        assert sp.unk_id() not in sp.encode(ch), ch


def test_nllb_safe_leaves_nothing_the_tokenizer_cannot_encode():
    sp = _tokenizer()
    text = "The minimum area is about 2,500–3,000 km2 — it “grows” to 16,000 km² in the lake’s wet season (≈ 5×)."
    safe = translator.nllb_safe(text)
    assert sp.unk_id() not in sp.encode(safe)
    assert "2,500-3,000" in safe and "km²" in safe and "≈ 5×" in safe


@pytest.mark.parametrize(
    ("text", "want"),
    [
        ("about 2,500–3,000 km2", "about 2,500-3,000 km2"),
        ("10,000 – 16,000", "10,000-16,000"),
        ("the lake — the largest", "the lake - the largest"),
        ("the “lake” isn’t ‘small’", "the \"lake\" isn't 'small'"),
        ("× ² ° ≈ →", "× ² ° ≈ →"),  # known to NLLB: unchanged
    ],
)
def test_nllb_safe(text, want):
    assert translator.nllb_safe(text) == want
    assert not set(UNKNOWN_TO_NLLB) & set(translator.nllb_safe(text))


def test_drop_unknown_is_the_last_guard():
    assert translator.drop_unknown("ប្រហែល 2,500  ⁇ 3,000 km2 [1]។") == "ប្រហែល 2,500-3,000 km2 [1]។"
    assert translator.drop_unknown("- ក ⁇ ខ\n\nline  ") == "- ក ខ\n\nline  "  # other lines keep their breaks
    assert translator.drop_unknown("no mark  \n") == "no mark  \n"


def test_a_khmer_answer_never_carries_the_unknown_mark(monkeypatch):
    from app.harness import finalize as fin

    async def to_khmer(*_a, **_k):
        return "តំបន់អប្បបរមាគឺប្រហែល 2,500  ⁇ 3,000 km2 ⁇ ។"

    monkeypatch.setattr(fin, "_to_khmer", to_khmer)
    res = _finalize("The minimum area is about 2,500–3,000 km2.", "KM")
    assert "⁇" not in res["content"] and "2,500-3,000" in res["content"]


# ---------------------------------------------------------------- 2. "12th century" is not a decade


def _echo(monkeypatch):
    seen: list[str] = []

    async def fake(sentences, src, tgt):
        seen.extend(sentences)
        return [f"«{s}»" for s in sentences]

    monkeypatch.setattr(translator, "translate_sentences", fake)
    return seen


async def test_a_century_is_written_by_code(monkeypatch):
    seen = _echo(monkeypatch)
    out = await translator.translate_markdown(
        "Angkor Wat was built in the first half of the 12th century [1].", "EN", "KM"
    )
    assert seen == ["Angkor Wat was built in the first half of the X1."]  # NLLB never sees "century"
    assert out == "«Angkor Wat was built in the first half of the សតវត្សទី១២.» [1]"


@pytest.mark.parametrize(
    ("text", "km"),
    [
        ("in the twelfth century.", "សតវត្សទី១២"),
        ("ពាក់កណ្តាលដំបូងនៃ 12th century.", "នៃសតវត្សទី១២"),  # no space between Khmer words
        ("in the 21st century.", "សតវត្សទី២១"),
        ("in the twenty-first century.", "សតវត្សទី២១"),
        ("in the 1st century.", "សតវត្សទី១"),
    ],
)
async def test_century_forms(monkeypatch, text, km):
    _echo(monkeypatch)
    assert km in await translator.translate_markdown(text, "EN", "KM")


async def test_other_centuries_and_english_targets_are_left_to_the_model(monkeypatch):
    seen = _echo(monkeypatch)
    await translator.translate_markdown("Not in this century.", "EN", "KM")
    await translator.translate_markdown("សតវត្សទី១២ century 12th century.", "KM", "EN")
    assert seen == ["Not in this century.", "សតវត្សទី១២ century 12th century."]


async def test_a_lost_term_placeholder_keeps_the_english_words(monkeypatch):
    async def fake(sentences, src, tgt):
        return ["no placeholder" for _ in sentences]

    monkeypatch.setattr(translator, "translate_sentences", fake)
    out = await translator.translate_markdown("It was built in the 12th century.", "EN", "KM")
    assert out == "It was built in the 12th century."


# ---------------------------------------------------------------- 3. no invented "reported on" date

SRC = [
    {"n": 1, "text": "The maximum area is 16,000 km2 (6,200 sq mi).", "publishedAt": None},
    {"n": 2, "text": "Figures released on 3 March 2024 show growth.", "publishedAt": "2026-10-09"},
]


def _drop(text, rules):
    return source_dates.drop_unsourced(text, rules.patterns["style.reportedDateIntro"][0], SRC)


@pytest.mark.parametrize(
    ("text", "want"),
    [
        (
            "* The maximum area is 16,000 km2 (reported on 2 October 2026) [1].",
            "* The maximum area is 16,000 km2 [1].",
        ),
        ("As of 2 October 2026, the area is 16,000 km2 [1].", "The area is 16,000 km2 [1]."),
        ("The area, as of October 2, 2026, is 16,000 km2 [1].", "The area is 16,000 km2 [1]."),
        ("The area is 16,000 km2 (wet season, as of 2026-10-02) [1].", "The area is 16,000 km2 (wet season) [1]."),
        ("- As of 2 October 2026, it is big [1]. As of 3 May 2025, it grew.", "- It is big [1]. It grew."),
    ],
)
def test_an_unsourced_reporting_date_is_removed(rules, text, want):
    assert _drop(text, rules) == want


@pytest.mark.parametrize(
    "text",
    [
        "Growth was reported on 3 March 2024 [2].",  # in source 2's text
        "The page was published on 9 October 2026 [2].",  # source 2's own date
        "The page was updated in October 2026 [2].",  # that month
        "It was built in 1150 [1].",  # a year alone is not a reporting date
        "The 2 October 2026 summit [1].",  # no reporting phrase
        "```\nreported on 2 October 2026\n```",  # code
    ],
)
def test_a_sourced_or_plain_date_stays(rules, text):
    assert _drop(text, rules) == text


def test_finalize_removes_the_invented_date_of_turn_2(rules):
    src = {
        "n": 1,
        "kind": "WEB",
        "url": "https://en.wikipedia.org/wiki/Tonle_Sap",
        "trust": "HIGH",
        "text": "The maximum area is 16,000 km2 (6,200 sq mi), and the volume is about 80 km3.",
    }
    res = _finalize(
        "* The maximum area is 16,000 km2 (reported on 2 October 2026) [1].",
        "EN",
        {"pipeline": "WEB", "sources": [src]},
    )
    assert "October" not in res["content"] and "16,000 km2" in res["content"]


# ---------------------------------------------------------------- 4. "(according to Source 4)"


@pytest.mark.parametrize(
    ("text", "want"),
    [
        (
            "It can be as high as 10,000–16,000 km2 (according to Source 4) [4].",
            "It can be as high as 10,000–16,000 km2 [4].",
        ),
        ("It is up to 250 km long (Source 5) [5].", "It is up to 250 km long [5]."),
        ("It grows to 10,000 km2 (according to Source 4).", "It grows to 10,000 km2 [4]."),
        ("It grows (as reported in Source 2 and Source 3).", "It grows [2, 3]."),
        ("Water rises (see source 2) [2] in June.", "Water rises [2] in June."),
        ("It is big [1] (according to the Source 1).", "It is big [1]."),
    ],
)
def test_source_labels_in_brackets(rules, text, want):
    st = rules.harness["style"]
    nar = rules.patterns["style.sourceNarration"]
    out = source_labels.clean(text, st, nar, [])
    assert out == want
    assert source_labels.clean(out, st, nar, []) == out  # idempotent


def test_finalize_removes_the_label_of_turn_2(rules):
    src = {"n": 1, "kind": "WEB", "url": "https://s1.example.org", "trust": "NEUTRAL", "text": "x"}
    res = _finalize(
        "The wet season area can be 10,000 km2 (according to Source 1) [1].",
        "EN",
        {"pipeline": "WEB", "sources": [src]},
    )
    assert "Source" not in res["content"]
