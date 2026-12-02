"""Calculator and date tools: the reference behaviour of HARNESS.md §6.1–6.2."""

from __future__ import annotations

import re
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app.harness.tools import datetime_results, enforce_calculator, find_expressions
from app.state import rules


def calc(text: str) -> list[tuple[str, str]]:
    return [(c.display, c.result) for c in find_expressions(text, rules().harness["tools"]["calculator"])]


@pytest.mark.parametrize(
    "text,display,result",
    [
        ("What is 1234 × 5678?", "1234 × 5678", "7006652"),
        ("what is 15% of 240", "15% of 240", "36"),
        ("Calculate (125 + 375) / 4", "(125 + 375) / 4", "125"),
        ("what is 10 minus 3 times 2", "10 minus 3 times 2", "4"),
        ("What is the square root of 144 plus 6?", "square root of 144 plus 6", "18"),
        ("compute 1,000 + 2,500", "1,000 + 2,500", "3500"),
        ("2+2", "2+2", "4"),
        ("what is 1/3", "1/3", "0.3333333333"),
        ("what is 2^100", "2^100", "too large"),
        ("what is 5 / 0", "5 / 0", "undefined (division by zero)"),
        ("how much is 12 x 3", "12 x 3", "36"),
        ("what is 2 ** 10", "2 ** 10", "1024"),
        ("what is 0.1 + 0.2", "0.1 + 0.2", "0.3"),
    ],
)
def test_calculator(text, display, result):
    assert calc(text) == [(display, result)]


@pytest.mark.parametrize(
    "text",
    [
        "Read pages 3-4 for tomorrow",
        "The class starts at 7:30",
        "My exam is on 25/12/2026",
        "What happened on 2026-11-08?",
        "I am in grade 10",
        "Tell me about COVID-19",
        "Children aged 5 - 7 can join the club",
        "__import__('os').system('ls')",
    ],
)
def test_no_tool(text):
    assert calc(text) == []


def test_never_eval():
    assert calc("what is (lambda: 1)() + 2") == [] or all(r != "3" for _, r in calc("what is (lambda: 1)() + 2"))


NOW = datetime(2026, 11, 8, 1, 30, tzinfo=ZoneInfo("Asia/Phnom_Penh"))


def test_datetime_lines():
    out = datetime_results("How many days until 25 December 2026?", NOW, "Asia/Phnom_Penh")
    lines = [f"{t['input']}: {t['output']}" for t in out]
    assert lines[0] == "Current date and time: Sunday, 8 November 2026, 01:30 (Asia/Phnom_Penh)"
    assert "Days from today (8 November 2026) to 25 December 2026: 47" in lines
    assert "Day of the week for 25 December 2026: Friday" in lines


@pytest.mark.parametrize("text", ["What day is December 25, 2026?", "what day is 2026-12-25", "what day is 25/12/2026"])
def test_date_formats(text):
    out = datetime_results(text, NOW, "Asia/Phnom_Penh")
    assert {"tool": "DATETIME", "input": "Day of the week for 25 December 2026", "output": "Friday"} in out


def test_days_between():
    out = datetime_results("How many days between 1 January 2026 and 1 March 2026?", NOW, "UTC")
    assert {"tool": "DATETIME", "input": "Days between 1 January 2026 and 1 March 2026", "output": "59"} in out


def test_enforce_calculator():
    tools = [{"tool": "CALCULATOR", "input": "1234 × 5678", "output": "7006652"}]
    assert enforce_calculator("It is 7,006,652.", tools) == "It is 7,006,652."
    fixed = enforce_calculator("It is about 7 million.", tools)
    assert fixed.endswith("**Exact result:** 1234 × 5678 = 7006652")


# ---------------------------------------------------------------- Khmer digits and words, fixed shapes (feature 03)

EV_271 = "១២៥ គុណ ៤ ស្មើប៉ុន្មាន"  # ai-service/calibration/everyday.json: got an essay about the number four
EV_272 = "២០២៦ ដក ១៩៩៨ ស្មើប៉ុន្មាន"  # got a Bible passage


def test_everyday_khmer_cases():
    assert calc(EV_271) == [("១២៥ គុណ ៤", "500")]
    assert calc(EV_272) == [("២០២៦ ដក ១៩៩៨", "28")]


@pytest.mark.parametrize(
    "text,result",
    [
        ("១២៥គុណ៤ស្មើប៉ុន្មាន", "500"),  # no spaces, as Khmer is usually written
        ("125 គុណនឹង ៤ ស្មើប៉ុន្មាន", "500"),  # mixed ASCII and Khmer digits
        ("១០០ ចែកនឹង ៨ ស្មើប៉ុន្មាន", "12.5"),
        ("៧ បូក ៨ ស្មើប៉ុន្មាន", "15"),
        ("គណនា ១៥០០ ដកចេញ ២៥០", "1250"),
        ("២០ ភាគរយ នៃ ២៥០ ស្មើប៉ុន្មាន", "50"),
        ("១២ × ៣ ស្មើប៉ុន្មាន", "36"),
        ("១,២០០ + ៣០០ ស្មើប៉ុន្មាន", "1500"),
    ],
)
def test_khmer_words_and_digits(text, result):
    assert [r for _, r in calc(text)] == [result]


@pytest.mark.parametrize(
    "text,display,result",
    [
        ("what is 20% off 50", "20% off 50", "40"),
        ("How much is 15 percent off $80?", "15 percent off $80", "68"),
        ("percent change from 80 to 100", "percent change from 80 to 100", "25"),
        ("what is the percentage decrease from 200 to 150", "percentage decrease from 200 to 150", "-25"),
        ("average of 3, 4 and 5", "average of 3, 4 and 5", "4"),
        ("what is the mean of 2, 4, 6, 8", "mean of 2, 4, 6, 8", "5"),
        ("average of 1.5 and 2.5", "average of 1.5 and 2.5", "2"),
    ],
)
def test_fixed_shapes(text, display, result):
    assert calc(text) == [(display, result)]


@pytest.mark.parametrize(
    "text",
    [
        "ខ្ញុំកើតនៅឆ្នាំ ១៩៩៨",  # a Khmer year in a sentence
        "ប្រទេសកម្ពុជាឆ្នាំ ២០២០-២០២១",  # a range
        "លេខទូរស័ព្ទរបស់ខ្ញុំគឺ ០១២ ៣៤៥ ៦៧៨ សូមទូរស័ព្ទមក",  # a phone number
        "លេខទូរស័ព្ទសាលារៀនរបស់ខ្ញុំគឺ ០១២-៣៤៥-៦៧៨",
        "ការប្រឡងនៅថ្ងៃ ២៥/១២/២០២៦",  # a date
        "ថ្នាក់ចាប់ផ្តើមម៉ោង ៧:៣០",  # a time
        "អានទំព័រ ៣-៤ សម្រាប់ថ្ងៃស្អែក",  # pages 3-4
        "គាត់ដកស្រង់ពាក្យ ២ ឃ្លា",  # ដក inside another word
        "ចែករំលែកសៀវភៅ ៣ ក្បាល ដល់សិស្ស ៤ នាក់",  # ចែក inside another word, no sum asked
        "my score went off 20 points",
        "the average student reads 3 books",
    ],
)
def test_khmer_and_shape_false_hits(text):
    assert calc(text) == []


def test_run_tools_reads_khmer_as_typed_first():
    from app.harness.tools import has_math, run_tools

    cfg = rules().harness["tools"]
    bad_pivot = "4 is how much equal to 125?"  # what the pivot makes of it
    assert has_math(EV_271, bad_pivot, cfg)
    out = run_tools(EV_271, bad_pivot, ["MATH"], NOW, "Asia/Phnom_Penh", cfg)
    assert out == [{"tool": "CALCULATOR", "input": "១២៥ គុណ ៤", "output": "500"}]
    # an English question still reads the model input first
    out = run_tools("what is 2+2", "what is 3+3", ["MATH"], NOW, "UTC", cfg)
    assert out[0]["output"] == "6"


def test_router_uses_the_shared_digit_table():
    from app.harness import router
    from app.harness.digits import KHMER_TO_ASCII, to_ascii

    assert router._KHMER_DIGITS is KHMER_TO_ASCII and to_ascii("២០២៦") == "2026"


async def test_exact_result_survives_the_khmer_output_path(monkeypatch):
    """F12 adds the exact line to the English answer before translation; the translator (stubbed) keeps digits."""
    from app.harness.finalize import finalize
    from app.models import translator

    seen: list[str] = []

    async def fake(text, src, tgt):
        seen.append(text)
        return "ចម្លើយ៖ " + " ".join(re.findall(r"\d+", text))

    monkeypatch.setattr(translator, "available", lambda: True)
    monkeypatch.setattr(translator, "translate_markdown", fake)
    tools = [{"tool": "CALCULATOR", "input": "១២៥ គុណ ៤", "output": "500"}]
    req = {
        "task": "MESSAGE",
        "attempt": 1,
        "user": {"guardProfile": "STANDARD", "outputLanguage": "KM"},
        "provider": {"kind": "HOST"},
        "context": {
            "pipeline": "CHAT",
            "modelInput": "125 times 4",
            "outputLanguage": "KM",
            "answerFormat": {},
            "sources": [],
            "tools": tools,
        },
        "output": {"content": "Four is a number that shows a quantity.", "finishReason": "STOP"},
    }
    res = await finalize(req)
    assert any("**Exact result:** ១២៥ គុណ ៤ = 500" in s for s in seen)  # F12 ran on the English text
    assert "500" in res["content"]


def test_calculator_rules_are_checked():
    from app.rules.loader import _check_calculator

    errors: list[str] = []
    _check_calculator(
        {
            "tools": {
                "calculator": {
                    "operators": {"x": ["គុណ"], "+": "បូក"},
                    "cues": [""],
                    "shapes": [{"pattern": "(?P<a>\\d+)", "to": "{b}"}, {"pattern": "(", "to": "{a}"}],
                }
            }
        },
        errors,
    )
    assert len(errors) == 5
    ok: list[str] = []
    _check_calculator({"tools": {"calculator": rules().harness["tools"]["calculator"]}}, ok)
    assert ok == []


@pytest.mark.parametrize(("text", "result"), [(EV_271, "500"), (EV_272, "28")])
async def test_everyday_khmer_math_through_prepare(monkeypatch, text, result):
    """The logged turns ran as CHAT with tools: []. Now: CALCULATOR from the Khmer text, even when the pivot is lost,
    and no web search although web search is on."""
    from collections import defaultdict
    from types import SimpleNamespace

    from app import features
    from app.harness.prepare import prepare
    from app.harness.profiles import resolve_profile
    from app.models import translator

    async def feats(force: bool = False):
        return SimpleNamespace(flags=defaultdict(lambda: True), causes={}, reasons={}, programs={})

    async def lost_pivot(t, src, tgt):
        return "How much is four?"  # the kind of pivot that sent ev-271 to an essay about the number four

    def no_web(*a, **k):
        raise AssertionError("web search for a calculation")

    import app.web.evidence as ev
    import app.web.searxng as sx

    monkeypatch.setattr(features, "get", feats)
    monkeypatch.setattr(translator, "available", lambda: True)
    monkeypatch.setattr(translator, "translate_markdown", lost_pivot)
    monkeypatch.setattr(sx, "search", no_web)
    monkeypatch.setattr(ev, "gather_stream", no_web)
    req = {
        "task": "MESSAGE",
        "user": {"id": "u1", "outputLanguage": "KM", "guardProfile": "STANDARD"},
        "provider": {"kind": "HOST", "profile": resolve_profile(rules().models, "HOST", "llama3.2", {})},
        "chat": {"id": "c1", "tab": "CHAT", "documentIds": []},
        "input": {"content": text, "webSearch": True},
        "history": [],
    }
    evs = [e async for e in prepare(req)]
    name, data = evs[-1]  # a bare calculation: the answer is written by code, no model call (owner, 2026-12-02)
    assert name == "answer" and data["context"]["toolAnswer"] is True
    assert [t["output"] for t in data["context"]["tools"] if t["tool"] == "CALCULATOR"] == [result]
    assert data["content"].endswith("= " + result.translate(str.maketrans("0123456789", "០១២៣៤៥៦៧៨៩")))
    assert data["originalContent"].endswith("= " + result) and data["context"]["pipeline"] == "CHAT"


# ---------------------------------------------------------------- calculation-only answers (live check, 2026-12-02)


@pytest.mark.parametrize(
    ("text", "only"),
    [
        (EV_271, True),
        (EV_272, True),
        ("តើ ១២ × ៣ ស្មើនឹងប៉ុន្មាន?", True),
        ("what is 125 times 4?", True),
        ("Calculate (125 + 375) / 4 please", True),
        ("what is 15% of 240 people in my class and why is it important", False),
        ("១២៥ គុណ ៤ ស្មើប៉ុន្មាន ហើយប្រាប់ពីប្រវត្តិគណិតវិទ្យា", False),  # a second ask: not calculation only
    ],
)
def test_calculation_only(text, only):
    from app.harness.tools import calculation_only, run_tools

    cfg = rules().harness
    tools = run_tools(text, text, ["MATH"], NOW, "UTC", cfg["tools"])
    assert tools and calculation_only(text, tools, cfg) is only


def test_plain_calculation_and_khmer_line():
    from app.harness.tools import khmer_answer, plain_calculation

    out = plain_calculation("## Conversion\n\n125 × 4 = 500.\n\n```\n# code\n```")
    assert out == "125 × 4 = 500.\n\n```\n# code\n```"
    tools = [{"tool": "CALCULATOR", "input": "១២៥ គុណ ៤", "output": "500"}]
    assert khmer_answer(tools, rules().harness["tools"]["calculator"]["khmerAnswer"]) == "១២៥ គុណ ៤ = ៥០០"


async def test_khmer_calculation_answer_is_built_by_code(monkeypatch):
    """Live run: the English answer opened with "## Conversion" and NLLB wrote "fill" for "multiply"."""
    from app.harness.finalize import finalize
    from app.models import translator

    async def nllb(text, src, tgt):
        raise AssertionError("a calculation-only answer is not translated")

    monkeypatch.setattr(translator, "available", lambda: True)
    monkeypatch.setattr(translator, "translate_markdown", nllb)
    tools = [{"tool": "CALCULATOR", "input": "១២៥ គុណ ៤", "output": "500"}]
    req = {
        "task": "MESSAGE",
        "attempt": 1,
        "user": {"guardProfile": "STANDARD", "outputLanguage": "KM"},
        "provider": {"kind": "HOST"},
        "context": {
            "pipeline": "CHAT",
            "modelInput": "125 times 4",
            "outputLanguage": "KM",
            "answerFormat": {},
            "sources": [],
            "tools": tools,
            "calculationOnly": True,
        },
        "output": {"content": "## Conversion\n\n125 multiplied by 4 equals 500.", "finishReason": "STOP"},
    }
    res = await finalize(req)
    assert res["content"] == "១២៥ គុណ ៤ = ៥០០"
    assert res["originalContent"] == "125 multiplied by 4 equals 500."  # no heading


async def test_calculation_only_is_set_by_prepare(monkeypatch):
    from collections import defaultdict
    from types import SimpleNamespace

    from app import features
    from app.harness.prepare import prepare
    from app.harness.profiles import resolve_profile
    from app.models import translator

    async def feats(force: bool = False):
        return SimpleNamespace(flags=defaultdict(bool), causes={}, reasons={}, programs={})

    monkeypatch.setattr(features, "get", feats)
    monkeypatch.setattr(translator, "available", lambda: False)

    async def ctx_of(text: str) -> dict:
        req = {
            "task": "MESSAGE",
            "user": {"id": "u1", "outputLanguage": "EN", "guardProfile": "STANDARD"},
            "provider": {"kind": "HOST", "profile": resolve_profile(rules().models, "HOST", "llama3.2", {})},
            "chat": {"id": "c1", "tab": "CHAT", "documentIds": []},
            "input": {"content": text, "webSearch": False},
            "history": [],
        }
        return dict([e async for e in prepare(req)])

    got = await ctx_of(EV_271)  # a bare calculation is now written by code (event `answer`, owner 2026-12-02)
    assert got["answer"]["context"].get("calculationOnly") is True and got["answer"]["context"]["toolAnswer"]
    assert "calculationOnly" not in (await ctx_of("Explain photosynthesis"))["prepared"]["context"]


# ---------------------------------------------------------------- unit conversion (feature-queue 13)


def conv(text: str) -> list[tuple[str, str]]:
    from app.harness.tools import find_conversions

    return [(t["input"], t["output"]) for t in find_conversions(text, rules().harness["tools"]["units"])]


@pytest.mark.parametrize(
    ("text", "want"),
    [
        # length, weight, volume, area, speed, data, time
        ("convert 5 miles to km", ("5 mi", "8.04672 km")),
        ("how many feet in 3 miles", ("3 mi", "15840 ft")),
        ("how many cm is 5 inches?", ("5 in", "12.7 cm")),
        ("what is 1,000 g in kg", ("1000 g", "1 kg")),
        ("2.5 kg to lb", ("2.5 kg", "5.51156 lb")),
        ("3 tonnes in kilograms", ("3 t", "3000 kg")),
        ("2 gallons to liters", ("2 gal", "7.57082 l")),
        ("500 ml in cups", ("500 ml", "2.11338 cup")),
        ("1 acre to m2", ("1 acre", "4046.86 m²")),
        ("1 rai to square meters", ("1 rai", "1600 m²")),
        ("3 hectares in rai", ("3 ha", "18.75 rai")),
        ("60 km/h to mph", ("60 km/h", "37.2823 mph")),
        ("10 m/s in km/h", ("10 m/s", "36 km/h")),
        ("2 GB to MB", ("2 GB", "2048 MB")),
        ("1.5 hours in minutes", ("1.5 h", "90 min")),
        ("how many seconds in 2 days", ("2 day", "172800 s")),
        # temperature both ways, offsets
        ("100 °F in celsius", ("100 °F", "37.7778 °C")),
        ("37 °C to fahrenheit", ("37 °C", "98.6 °F")),
        ("-40 C to F", ("-40 °C", "-40 °F")),
        ("0 kelvin to celsius", ("0 K", "-273.15 °C")),
        ("25 degrees celsius in kelvin", ("25 °C", "298.15 K")),
        # Khmer names and Khmer digits
        ("៥ គីឡូម៉ែត្រ ស្មើនឹងប៉ុន្មានម៉ែត្រ", ("5 km", "5000 m")),
        ("៣០ អង្សាសេ ជា ហ្វារិនហៃ", ("30 °C", "86 °F")),
        ("២ ម៉ោង ស្មើនឹង នាទី ប៉ុន្មាន", ("2 h", "120 min")),
        ("១០ គីឡូក្រាម ទៅជា ផោន", ("10 kg", "22.0462 lb")),
    ],
)
def test_conversions(text, want):
    assert conv(text) == [want]


@pytest.mark.parametrize(
    "text",
    [
        "5 m tall building in 2020",
        "5 kg to km",  # two groups
        "10 furlongs to m",  # unknown unit
        "I walked 5 km to school",
        "3 days in a row",
        "5 m in m",
        "the 2 in 1 laptop",
        "it costs 5 dollars to 10 dollars",
    ],
)
def test_no_conversion(text):
    assert conv(text) == []


def test_units_reach_run_tools_and_has_math():
    from app.harness.tools import has_math, line, run_tools

    cfg = rules().harness["tools"]
    now = datetime(2026, 12, 2, tzinfo=ZoneInfo("Asia/Phnom_Penh"))
    assert has_math("convert 5 miles to km", "convert 5 miles to km", cfg)
    out = run_tools("convert 5 miles to km", "convert 5 miles to km", ["MATH"], now, "Asia/Phnom_Penh", cfg)
    assert out == [{"tool": "UNIT", "input": "5 mi", "output": "8.04672 km"}]
    assert line(out[0]) == "5 mi = 8.04672 km"
    assert not has_math("5 m tall building in 2020", "5 m tall building in 2020", cfg)


def test_f12_checks_the_number_of_a_unit_result():
    tools = [{"tool": "UNIT", "input": "5 mi", "output": "8.04672 km"}]
    assert enforce_calculator("Five miles is 8.04672 km.", tools) == "Five miles is 8.04672 km."
    assert enforce_calculator("Five miles is 8.04672 kilometres.", tools).count("Exact result") == 0
    fixed = enforce_calculator("Five miles is about 8 km.", tools)
    assert fixed.endswith("**Exact result:** 5 mi = 8.04672 km")
    assert enforce_calculator("៥ ម៉ាយ ស្មើនឹង ៨.០៤៦៧២ គីឡូម៉ែត្រ", tools).count("Exact result") == 0  # Khmer digits


def test_unit_rules_are_checked():
    from app.rules.loader import _check_units

    errors: list[str] = []
    bad = {"groups": {"a": {"x": {"factor": "0", "names": ["y"]}}, "b": {"z": {"factor": "oops", "names": ["Y"]}}}}
    _check_units({"tools": {"units": bad}}, errors)
    assert len(errors) == 3
    ok: list[str] = []
    _check_units({"tools": {"units": rules().harness["tools"]["units"]}}, ok)
    assert ok == []


@pytest.mark.parametrize(
    ("text", "want"),
    [("sqrt(144)", [("sqrt(144)", "12")]), ("2+2 and tell me a joke", [("2+2", "4")]),
     ("7 times 8 in Khmer words", [("7 times 8", "56")]), ("a 3-4 day trip to Siem Reap", [])],
)  # fmt: skip
def test_qa3_calculator_gaps(text, want):
    assert calc(text) == want


def test_how_many_seconds_in_a_day():
    from app.harness.tools import find_conversions

    units = rules().harness["tools"]["units"]
    assert find_conversions("how many seconds in a day", units) == [
        {"tool": "UNIT", "input": "1 day", "output": "86400 s"}
    ]
