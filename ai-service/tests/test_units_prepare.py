# ruff: noqa: F811 — the fixtures imported from test_features / test_web_default are used as parameters
"""Feature-queue 13 through MESSAGE prepare: a unit question gets a UNIT tool result, the TOOL RESULTS line, and no
web search; a sentence with a unit but no conversion stays as before."""

from __future__ import annotations

import pytest

from tests.test_features import _events, isolated, live, rembg_home, up  # noqa: F401
from tests.test_web_default import _last, _req, web  # noqa: F401


@pytest.mark.parametrize(
    ("text", "line"),
    [
        ("convert 5 miles to km", "5 mi = 8.04672 km"),
        ("how many feet in 3 miles?", "3 mi = 15840 ft"),
        ("what is 100 °F in celsius", "100 °F = 37.7778 °C"),
        ("៥ គីឡូម៉ែត្រ ស្មើនឹងប៉ុន្មានម៉ែត្រ", "5 km = 5000 m"),
    ],
)
async def test_unit_question_gets_the_tool(live, web, text, line):
    events = await _events(_req(text))
    tools = [d for n, d in events if n == "tools"]
    assert tools and tools[0][0]["tool"] == "UNIT"
    name, data = events[-1]  # a bare conversion is written by code from the tool (owner, 2026-12-02)
    english = data["originalContent"] or data["content"]  # a Khmer question: Khmer digits shown, English kept
    assert name == "answer" and english == line and data["context"]["toolAnswer"] is True
    assert web["searched"] == 0 and data["context"]["pipeline"] == "CHAT"


async def test_no_tool_without_a_conversion(live, web):
    events = await _events(_req("Is a 5 m tall building in 2020 big?"))
    assert not [d for n, d in events if n == "tools"]
