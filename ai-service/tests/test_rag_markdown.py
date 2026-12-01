"""Markdown and text files keep their line structure at ingest (app/rag/parse.clean keep_lines, app/rag/chunking
structured): table rows, list items, headings and code blocks stay lines, chunks are cut between them and never
inside a table row. PDF and DOCX keep today's behaviour."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.rag.chunking import chunk_pages
from app.rag.parse import clean, is_text_file

MD = """# Study plan

This plan covers three
subjects and wraps over
two lines.

## Timetable

| Day | Subject | Hours |
| --- | --- | --- |
| Monday | Maths | 2 |
| Tuesday | Physics | 3 |

## Topics

- Maths
  - Algebra
  - Geometry
    with a wrapped line
- Physics
  1. Motion
  2. Energy

## Example

```python
def add(a, b):

    return a + b
```

Done.
"""


def _small(rules, target: int = 40) -> dict:
    return {
        **rules.harness,
        "chunking": {**rules.harness["chunking"], "targetTokens": target, "overlapTokens": 10, "minChunkTokens": 5},
    }


def _page(rules, text: str = MD) -> str:
    (page,) = clean([text], rules.guardrails, keep_lines=True)
    return page


def test_clean_keeps_tables_lists_and_code(rules):
    page = _page(rules)
    assert "This plan covers three subjects and wraps over two lines." in page  # wrapped prose is joined
    assert "| Day | Subject | Hours |\n| --- | --- | --- |\n| Monday | Maths | 2 |\n| Tuesday | Physics | 3 |" in page
    assert "- Maths\n  - Algebra\n  - Geometry with a wrapped line\n- Physics\n  1. Motion\n  2. Energy" in page
    assert "```python\ndef add(a, b):\n\n    return a + b\n```" in page  # code verbatim, its blank line too
    assert _page(rules, page) == page  # cleaning the clean text changes nothing


def test_hard_line_break_stays_a_line(rules):
    assert _page(rules, "Line one  \nline two\nline three") == "Line one\nline two line three"


def test_pdf_and_docx_keep_todays_cleaning(rules):
    (old,) = clean([MD], rules.guardrails)
    assert "| Day | Subject | Hours | | --- |" in old  # PDF/DOCX path: wrapped lines are still joined
    assert is_text_file(Path("a.md"), "text/markdown") and is_text_file(Path("a.txt"), "text/plain")
    assert not is_text_file(Path("a.pdf"), "application/pdf")
    assert not is_text_file(Path("a.docx"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document")


@pytest.mark.parametrize("target", [20, 40, 400])
def test_chunks_are_cut_between_lines_and_match_the_page(rules, target):
    page = _page(rules)
    chunks = chunk_pages([page], False, _small(rules, target), structured=True)
    assert chunks
    for c in chunks:
        assert page[c.start : c.end] == c.text  # offsets point into the stored page text (viewer highlight)
        assert c.start == 0 or page[c.start - 1] in "\n "  # a chunk starts at a line (or a sentence)
        assert c.end == len(page) or page[c.end] == "\n" or page[c.end - 1] in ".!?"
        for line in c.text.split("\n"):
            if line.strip().startswith("|"):
                assert line.strip().endswith("|"), line  # never part of a table row
    rows = [ln for ln in page.split("\n") if ln.startswith("|")]
    assert all(any(row in c.text for c in chunks) for row in rows)


def test_a_section_starts_a_chunk(rules):
    page = _page(rules)
    chunks = chunk_pages([page], False, _small(rules, 60), structured=True)
    # each section is big enough (minChunkTokens 5), so each starts its own chunk, without the end of the one before
    assert [c.text.split("\n", 1)[0] for c in chunks] == ["# Study plan", "## Timetable", "## Topics", "## Example"]


def test_long_table_is_cut_between_rows(rules):
    rows = "\n".join(f"| Student {i} | Score {i} | Passed in round {i} of the exam |" for i in range(60))
    page = _page(rules, f"# Results\n\n| Name | Score | Note |\n| --- | --- | --- |\n{rows}\n")
    chunks = chunk_pages([page], False, rules.harness, structured=True)
    assert len(chunks) > 1
    for c in chunks:
        assert all(ln.startswith("|") and ln.endswith("|") for ln in c.text.split("\n") if ln and ln[0] == "|")
        assert c.text.split("\n")[-1].endswith("|")


def test_long_code_block_is_cut_between_its_lines(rules):
    code = "\n".join(f"    total_{i} = compute_value({i}) + offset" for i in range(120))
    page = _page(rules, f"Intro.\n\n```python\n{code}\n```\n")
    chunks = chunk_pages([page], False, rules.harness, structured=True)
    assert len(chunks) > 1
    lines = set(page.split("\n"))
    for c in chunks:
        assert all(ln in lines for ln in c.text.split("\n")[1:-1])  # whole lines inside
        assert c.text.split("\n")[-1] in lines
