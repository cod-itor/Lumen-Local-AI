"""Outline order (app/harness/structured.outline_order, rules/harness.yaml → pages.outline): an opening section
first, Conclusion then References last, at most one of each kind. Found live: llama3.2 put Future Development and
Case Studies after the Conclusion."""

from __future__ import annotations

import pytest

from app.harness import structured


def _s(*titles: str) -> list[dict]:
    return [{"title": t, "brief": f"About {t}.", "points": ["a", "b"]} for t in titles]


def _order(rules, *titles: str) -> list[str]:
    return [s["title"] for s in structured.outline_order(_s(*titles), rules)]


@pytest.mark.parametrize(
    ("titles", "want"),
    [
        (
            [
                "Introduction",
                "Current Use",
                "Benefits and Challenges",
                "Conclusion",
                "Future Development",
                "Case Studies",
            ],
            [
                "Introduction",
                "Current Use",
                "Benefits and Challenges",
                "Future Development",
                "Case Studies",
                "Conclusion",
            ],
        ),
        (["Causes", "Overview", "Effects"], ["Overview", "Causes", "Effects"]),
        (["References", "Conclusion", "Body", "Introduction"], ["Introduction", "Body", "Conclusion", "References"]),
        (["Intro", "Summary", "Facts", "Conclusion"], ["Intro", "Facts", "Summary"]),  # one closing section
        (["Introduction", "Background", "History"], ["Introduction", "History"]),  # one opening section
        (["Final thoughts", "Sources", "Details"], ["Details", "Final thoughts", "Sources"]),
        (["History", "Culture", "Food"], ["History", "Culture", "Food"]),
        (["Conclusion"], ["Conclusion"]),
        (["សេចក្តីសន្និដ្ឋាន", "ប្រវត្តិ", "សេចក្តីផ្តើម", "ឯកសារយោង"], ["សេចក្តីផ្តើម", "ប្រវត្តិ", "សេចក្តីសន្និដ្ឋាន", "ឯកសារយោង"]),
        (["Conclusions drawn from data", "Data"], ["Data", "Conclusions drawn from data"]),
        # the title must start with the word
        (["The Overview of a Summary", "Detail"], ["The Overview of a Summary", "Detail"]),
    ],
)
def test_order(rules, titles, want):
    assert _order(rules, *titles) == want


def test_outline_semantic_check_applies_the_order(rules):
    obj = {"title": "Solar power in Cambodia", "sections": _s("Introduction", "Conclusion", "Future", "Costs")}
    data, errors = structured.semantic("page_outline", obj, {"sections": {"min": 3, "max": 6}}, rules)
    assert errors == []
    assert [s["title"] for s in data["sections"]] == ["Introduction", "Future", "Costs", "Conclusion"]


def test_a_dropped_duplicate_can_leave_too_few(rules):
    obj = {"title": "T", "sections": _s("Introduction", "Overview", "Conclusion")}
    _, errors = structured.semantic("page_outline", obj, {"sections": {"min": 3, "max": 6}}, rules)
    assert errors == ["$.sections: at least 3 sections, got 2"]  # the repair asks for another section
