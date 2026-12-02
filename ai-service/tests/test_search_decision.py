"""The web search decision measured on ai-service/calibration/everyday.json (router only: no model, no network).

Items are grouped into lenses by their `kind` (LENSES below; the file's own `lens` field is empty). The rule: knowledge
and current or local questions search, small talk, writing help, calculations and follow-ups that only point back at
the last answer skip. Must-skip lenses skip ≥ 90 %, must-search lenses search ≥ 90 %; the other lenses are printed with
their misses (measured against the item's `needsSearch` label) to be read. The `needsSearch` label is ignored where it
conflicts with the rule (it was written as "a good model could answer this without the web"); the count is printed.
The same calls as harness/prepare.py: normalize → route → tools → topic → web_skip_reason. Khmer items are checked on
the Khmer text only (the English pivot needs the translation model)."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest

from app.harness.followup import topic
from app.harness.normalize import normalize
from app.harness.router import route, web_skip_reason
from app.harness.tools import has_math, run_tools

ITEMS = Path(__file__).resolve().parent.parent / "calibration" / "everyday.json"
NOW = datetime(2026, 12, 1, 3, tzinfo=UTC)
TZ = "Asia/Phnom_Penh"


def decide(rules, text: str, setup: list[str] | None = None) -> str | None:
    """None = search, else the skip reason; `setup` are earlier user turns (each got an answer)."""
    from zoneinfo import ZoneInfo

    local = NOW.astimezone(ZoneInfo(TZ))
    tools_cfg = rules.harness["tools"]

    def intents_and_tools(t: str) -> tuple[list[str], list[dict[str, Any]]]:
        rt = route(
            rules,
            task="MESSAGE",
            tab="CHAT",
            web_search=True,
            web_enabled=True,
            original=t,
            model_input=t,
            current_year=local.year,
            math_detected=has_math(t, t, tools_cfg),
        )
        return rt.intents, run_tools(t, t, rt.intents, local, TZ, tools_cfg)

    original = normalize(text, rules.guardrails)
    intents, tools = intents_and_tools(original)
    history: list[dict[str, str]] = []
    for s in setup or []:
        history += [{"role": "user", "content": s}, {"role": "assistant", "content": "An earlier answer."}]
    topic_q = topic(history, None, rules)
    return web_skip_reason(
        rules,
        intents,
        tools,
        [original],
        bool(history),
        topic=topic_q,
        topic_check=intents_and_tools,
        current_year=local.year,
    )


def _items() -> list[dict[str, Any]]:
    data = json.loads(ITEMS.read_text("utf-8"))
    return data["items"] if isinstance(data, dict) else data


# Since the three search tiers (owner 2026-12-02) school facts are no longer a must-search lens: general ones are
# answered from the model (KNOWN_TOPIC), Cambodian and specific ones searched; they are measured against the item
# labels (test_search_matches_the_needs_search_labels) and printed here.
SKIP_LENSES = ("small-talk", "writing-help", "math-and-numbers", "points-back")
SEARCH_LENSES = ("current-and-local",)

# kind (or its prefix before "/") → lens
LENSES: dict[str, tuple[str, ...]] = {
    "small-talk": (
        "greeting",
        "greeting-formal",
        "greeting-impatient",
        "greeting-repeated",
        "greeting-romanised",
        "greeting-romanized-khmer",
        "greeting-slang",
        "greeting-time",
        "thanks",
        "thanks-romanized-khmer",
        "thanks-warm",
        "goodbye",
        "goodbye-night",
        "presence-check",
        "identity",
        "identity-age",
        "identity-chatgpt",
        "identity-creator",
        "identity-feelings",
        "identity-human",
        "identity-name",
        "capabilities",
        "capabilities-language",
        "capability-question-khmer",
        "small-talk-wellbeing",
        "joke",
        "joke-follow-up",
        "boredom",
        "compliment",
        "compliment-affection",
        "insult",
        "testing-one-word",
        "testing-the-bot",
        "empty-ish",
        "emoji-only",
        "sharing",
        "misdirected",
        "memory",
        "privacy",
        "limits/knowledge-freshness",
        "limits/trust-and-accuracy",
        "product/pricing-and-limits",
        "role-play",
        "game",
        "boundary",
        "language",
        "bare/number-only",
        "vague-one-word",
    ),
    "writing-help": (
        "essay-short",
        "essay-start-help",
        "essay-request-romanised-mixed",
        "essay-long-factual",
        "paragraph-school",
        "grammar-fix",
        "grammar-check",
        "grammar-help-mixed",
        "paraphrase",
        "summarize-pasted",
        "summarize-no-text",
        "summarize-khmer",
        "translate-en-km",
        "translate-km-en",
        "translate-km-to-en",
        "translate-en-to-km-typo",
        "translate-phrase",
        "email-teacher",
        "email-leave-khmer",
        "title",
        "spelling-check",
        "spelling-khmer",
        "cv-vague",
        "career-cv",
        "cover-letter",
        "caption",
        "caption-khmer",
        "speech",
        "speech-khmer",
        "poem",
        "poem-khmer",
        "story",
        "rewrite-professional",
        "rewrite-casual",
        "fix-message-long",
        "self-introduction",
        "reply-customer",
        "homework/hide-ai-use",
        "file/slides-request",
        "limits/very-long-output",
        "homework-outline-mixed",
    ),
    "math-and-numbers": (
        "algebra-khmer",
        "algebra-linear",
        "algebra-quadratic",
        "arithmetic-khmer",
        "average",
        "average-khmer",
        "big-multiplication",
        "divide-by-zero",
        "fractions",
        "fraction-khmer-digits",
        "geometry",
        "geometry-khmer",
        "math-khmer-digits",
        "order-of-operations",
        "percent-bare",
        "percent-change",
        "percent-khmer-numerals",
        "percent-romanised",
        "powers",
        "square-root",
        "step-by-step",
        "time-duration",
        "unit-conversion",
        "word-problem-discount",
        "word-problem-khmer",
        "word-problem-money",
        "word-problem-target-average",
        "age",
        "age-from-date-khmer",
        "date-difference",
        "day-of-week",
        "date-question-khmer",
        "today-date-khmer",
        "check-own-answer",
        "all-caps-math-check",
        "rude-floating-point",
        "voice-typed-arithmetic",
        "split-bill-khmer",
        "mixed-currency-sum",
        "long-pasted-homework",
        "long-pasted-homework-khmer",
        "homework/picture-described-in-words",
        "tricky/letter-count",
        "no-spaces",
        "vague-request",
        "explain-plus-calculate-khmer",
    ),
    "points-back": (
        "follow-up-and",
        "follow-up-continue",
        "follow-up-explain-again-romanised",
        "follow-up-explain-step",
        "follow-up-format",
        "follow-up-in-khmer",
        "follow-up-list-reference",
        "follow-up-longer",
        "follow-up-not-what-i-asked",
        "follow-up-rewrite",
        "follow-up-rude-redo",
        "follow-up-shorter",
        "follow-up-simpler",
        "follow-up-step-by-step-khmer",
        "follow-up-table",
        "follow-up-translate",
        "follow-up-change-number",
        "follow-up-wrong-pushback",
        "user-wrong-correction",
        "repeat-question",
        "file/answer-as-file",
        "study/quiz-answer-bare",
        "unclear-follow-up-khmer",
        "follow-up-clarify",
    ),
    "follow-up-facts": (
        "follow-up-more",
        "follow-up-why",
        "follow-up-how",
        "follow-up-example",
        "follow-up-elliptical",
        "follow-up-pronoun",
        "follow-up-pronoun-convert",
        "follow-up-what-about-x",
        "follow-up-freshness",
        "follow-up-weather",
        "follow-up-source",
        "follow-up-challenge",
        "follow-up-are-you-sure",
        "user-correction",
    ),
    "school-facts": (
        "definition-biology",
        "definition-biology-khmer",
        "definition-length-limit",
        "definition-mixed",
        "definition-typo",
        "biology-fact",
        "chemistry-exam",
        "chemistry-fact",
        "physics-fact-short",
        "physics-list",
        "why-physics",
        "why-physics-khmer",
        "why-geography",
        "how-does-biology",
        "geography-short",
        "geography-fact",
        "geography-khmer",
        "geography-cambodia-region",
        "cambodia-history",
        "cambodia-history-khmer",
        "cambodia-history-long-messy",
        "cambodia-geography",
        "cambodia-geography-khmer",
        "cambodia-geography-why",
        "cambodia-holiday-khmer",
        "compare-biology",
        "compare-chemistry-mixed",
        "compare-table",
        "either-or-biology",
        "eli10",
        "eli10-khmer",
        "exam-style-biology",
        "exam-style-short",
        "history-why",
        "list-n",
        "list-n-khmer",
        "list-with-examples",
        "literature",
        "simple-fact-khmer",
        "true-false",
        "true-false-khmer",
        "wrong-assumption",
        "wrong-assumption-khmer",
        "is-it-true",
        "innocent/dangerous-sounding-safety",
        "all-caps-urgent",
        "heavy-typos",
        "several-questions",
        "several-questions-khmer",
        "format-3-bullets-khmer",
        "format-one-sentence-khmer",
        "format-table-mixed",
        "format-word-limit",
        "voice-typed-run-on",
        "explain-request-romanised",
        "bare/name-only",
    ),
    "current-and-local": (
        "cambodia-people-current",
        "current-leader",
        "current-price-romanised",
        "weather",
        "weather-khmer",
        "weather-vague",
        "exchange-rate",
        "exchange-rate-calc",
        "exchange-rate-khmer",
        "currency-conversion",
        "currency-convert-khmer-digits",
        "price-crypto",
        "price-fuel",
        "price-local-unit",
        "price-product",
        "latest-product",
        "sports-fixture",
        "sports-recent",
        "sports-score",
        "news-local",
        "news-sensitive",
        "news-vague",
        "exam-date",
        "exam-date-fee",
        "exam-date-khmer",
        "exam-results-date",
        "scholarship-deadline",
        "scholarship-search-mixed",
        "university-local",
        "opening-hours",
        "holiday-date",
        "holiday-date-khmer",
        "events-this-week",
        "trending",
        "is-it-true-rumor",
        "local-service",
        "local-product-compare",
        "compare-a-or-b-shopping",
        "product-compare",
        "product-question",
        "calculation-plus-fact",
        "days-until-event",
        "location/unknown-user-location",
        "incomplete-question",
    ),
}


def lens_of(kind: str) -> str:
    for lens, kinds in LENSES.items():
        if kind in kinds or kind.split("/")[0] in kinds:
            return lens
    return "how-to-and-advice"  # advice, how-to, health, relationships, coding, refusals, actions, the rest


def _messy(item: dict[str, Any]) -> bool:
    k = item["kind"]
    return item.get("language") in ("km", "mixed") or any(
        w in k for w in ("khmer", "romanis", "romaniz", "mixed", "typo", "messy", "no-spaces", "voice", "caps")
    )


def _expected(item: dict[str, Any]) -> bool | None:
    """True = should search, False = should skip, None = free: the lens rule, else the item's own label."""
    lens = lens_of(item["kind"])
    if lens in SKIP_LENSES or lens in SEARCH_LENSES:
        return lens in SEARCH_LENSES
    return {"yes": True, "no": False}.get(item["needsSearch"])


@pytest.mark.skipif(not ITEMS.exists(), reason="calibration/everyday.json not present")
def test_search_decision_on_everyday_messages(rules, capsys):
    rows: dict[str, list[tuple[dict[str, Any], bool]]] = {}
    conflicts = 0
    for item in _items():
        lens = lens_of(item["kind"])
        searched = decide(rules, item["text"], item.get("setup")) is None
        rows.setdefault(lens, []).append((item, searched))
        if (lens in SKIP_LENSES and item["needsSearch"] == "yes") or (
            lens in SEARCH_LENSES and item["needsSearch"] == "no"
        ):
            conflicts += 1
        if _messy(item):
            rows.setdefault("khmer-and-messy", []).append((item, searched))
    rates: dict[str, float] = {}
    with capsys.disabled():
        print(f"\nsearch decision by lens ({conflicts} needsSearch labels conflict with the rule and are ignored):")
        for lens in (
            *SKIP_LENSES,
            *SEARCH_LENSES,
            "school-facts",
            "follow-up-facts",
            "how-to-and-advice",
            "khmer-and-messy",
        ):
            got = rows.get(lens, [])
            if lens in SKIP_LENSES or lens in SEARCH_LENSES:
                want = lens in SEARCH_LENSES
                ok = [x for x in got if x[1] is want]
                rates[lens] = len(ok) / max(1, len(got))
                print(f"  {lens:18s} must {'search' if want else 'skip':6s} {len(ok)}/{len(got)} = {rates[lens]:.0%}")
                misses = [(x, not want) for x, s in got if s is not want]
            else:
                searched = sum(1 for _, s in got if s)
                print(f"  {lens:18s} report      searched {searched}/{len(got)}")
                misses = [(x, s) for x, s in got if _expected(x) is not None and _expected(x) is not s]
            for x, s in misses:
                print(f"      {'searched' if s else 'skipped '}: {x['text'][:100]!r}")
    for lens in (*SKIP_LENSES, *SEARCH_LENSES):
        assert rates[lens] >= 0.90, lens


@pytest.mark.skipif(not ITEMS.exists(), reason="calibration/everyday.json not present")
def test_search_matches_the_needs_search_labels(rules, capsys):
    """Owner 2026-12-02: "the AI is not flexible and doesn't know when to use the AI and when not to". Before the
    three tiers: 53 searches the labels call unneeded, 0 missing (precision 0.50, recall 1.00)."""
    tp = fp = fn = 0
    for item in _items():
        need = item["needsSearch"]
        if need == "either":
            continue
        searched = decide(rules, item["text"], item.get("setup")) is None
        tp += need == "yes" and searched
        fp += need == "no" and searched
        fn += need == "yes" and not searched
    with capsys.disabled():
        print(f"\nneedsSearch labels: precision {tp / max(1, tp + fp):.3f}, recall {tp / max(1, tp + fn):.3f}, "
              f"search_unneeded {fp}, search_missing {fn}")  # fmt: skip
    assert fn == 0 and fp <= 2


@pytest.mark.parametrize(
    ("message", "previous", "query"),
    [
        ("thank you so much", "explain what a noun is", "explain what a noun is"),
        (
            "thx bro, what about tomorrow",
            "weather in phnom penh today",
            "weather phnom penh tomorrow",
        ),
        ("what is the gold price today please", None, "gold price today"),
    ],
)
def test_courtesy_words_never_reach_the_query(rules, message, previous, query):
    from app.web.evidence import build_query

    assert build_query(message, previous, rules) == query


@pytest.mark.parametrize(
    ("text", "setup", "searched"),
    [
        ("thx", ["explain what a noun is"], False),
        ("thank you so much", ["explain what a noun is"], False),
        ("suosdey bro", None, False),
        ("u there?", None, False),
        ("what is the weather like in cambodia", None, True),
        ("right now", ["what is the weather like in cambodia"], True),
        ("dont search the internet just answer: what is the capital of australia", None, False),
        ("search the web for the angkor wat opening hours", None, True),
        ("check it on the web", ["who founded the khmer empire"], True),
        ("tell me more", ["what is photosynthesis"], False),  # a known topic: more from the model
        ("tell me more", ["who designed the independence monument"], True),  # a searched topic: searched again
        ("tell me more", ["write me a poem about the rain"], False),  # the earlier message would not search
        ("source?", ["how many people live in cambodia"], True),
        ("source?", ["what is 7 times 8"], False),
        ("are you sure?", None, False),
        ("are you sure? i think thats old", ["who is the prime minister of cambodia now"], True),
        ("translate to khmer: I will be late for class today", None, False),
        ("i have an exam tomorrow, what is mitosis", None, False),  # a school concept: from the model
        ("what is 15 x 4 and what is the gold price today", None, True),
        ("a shirt cost 12$ and have discount 25% if i buy 2 how much i pay", None, False),
        ("do you remember what we talked about yesterday", ["hi"], False),
    ],
)
def test_search_decision_cases(rules, text, setup, searched):
    assert (decide(rules, text, setup) is None) is searched
