"""Pages stage 4 part B (app/pages/docx_io.py, /pages/docx-import, /pages/docx-export): Word files built here with
python-docx (tables, merged and nested cells, footnote marks, tracked changes, images, Khmer), odd files, the export
opened again with python-docx, the round trip, and the endpoint path checks."""

from __future__ import annotations

import io
import zipfile

import pytest
from docx import Document
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls, qn
from fastapi.testclient import TestClient

from app.errors import ServiceError
from app.pages import docx_io as D

H = {"X-Internal-Token": "test-internal-token"}


@pytest.fixture
def cfg(rules):
    return rules.harness["pages"]["docx"]


def _bytes(doc) -> bytes:
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def _lost(res: dict) -> dict[str, int]:
    out = {}
    for item in res["lost"]:
        name, _, n = item.partition(":")
        out[name] = int(n or 1)
    return out


# ---------------------------------------------------------------- import


def test_headings_paragraphs_and_inline(cfg):
    doc = Document()
    doc.add_paragraph("My report", style="Title")
    doc.add_heading("First part", level=1)
    p = doc.add_paragraph("Plain ")
    p.add_run("bold").bold = True
    p.add_run(" and ")
    p.add_run("italic").italic = True
    p.add_run(" and ")
    p.add_run("gone").font.strike = True
    doc.add_heading("Deeper", level=2)
    doc.add_paragraph("Text.")
    md = D.import_docx(_bytes(doc), cfg)["markdown"]
    assert md.startswith("# My report\n")
    assert "## First part" in md and "### Deeper" in md  # the top body level becomes ##
    assert "Plain **bold** and *italic* and ~~gone~~" in md


def test_first_h1_is_the_title_without_a_title_style(cfg):
    doc = Document()
    doc.add_heading("Essay title", level=1)
    doc.add_heading("Part", level=2)
    doc.add_paragraph("Body.")
    md = D.import_docx(_bytes(doc), cfg)["markdown"]
    assert md.startswith("# Essay title\n") and "## Part" in md


def test_lists_with_nesting(cfg):
    doc = Document()
    doc.add_paragraph("one", style="List Bullet")
    doc.add_paragraph("inner", style="List Bullet 2")
    doc.add_paragraph("two", style="List Bullet")
    doc.add_paragraph("Between.")
    doc.add_paragraph("first", style="List Number")
    doc.add_paragraph("second", style="List Number")
    md = D.import_docx(_bytes(doc), cfg)["markdown"]
    assert "- one\n  - inner\n- two" in md
    assert "1. first\n2. second" in md


def test_tables_merged_nested_pipes(cfg):
    doc = Document()
    t = doc.add_table(rows=3, cols=3)
    for i, row in enumerate(t.rows):
        for j, cell in enumerate(row.cells):
            cell.text = f"r{i}c{j}"
    t.cell(0, 0).text = "Name | id"
    t.cell(1, 1).merge(t.cell(1, 2))
    t.cell(2, 0).add_paragraph("second line")
    t.cell(2, 2).add_table(rows=1, cols=1).cell(0, 0).text = "inside"
    res = D.import_docx(_bytes(doc), cfg)
    md, lost = res["markdown"], _lost(res)
    lines = [ln for ln in md.splitlines() if ln.startswith("|")]
    assert len(lines) == 4 and lines[1].replace(" ", "").startswith("|---|")
    assert "Name \\| id" in lines[0] and "**" not in lines[0]
    assert "r2c0 second line" in md  # multi-paragraph cells joined with a space
    assert "inside" in md
    assert lost.get("MERGED_CELLS") and lost.get("NESTED_TABLES")


def test_tracked_changes_are_accepted(cfg):
    doc = Document()
    p = doc.add_paragraph("Keep ")
    p._p.append(
        parse_xml(
            f'<w:ins {nsdecls("w")} w:id="1" w:author="a" w:date="2026-01-01T00:00:00Z">'
            "<w:r><w:t>inserted</w:t></w:r></w:ins>"
        )  # fmt: skip
    )
    p._p.append(
        parse_xml(
            f'<w:del {nsdecls("w")} w:id="2" w:author="a" w:date="2026-01-01T00:00:00Z">'
            '<w:r><w:delText xml:space="preserve"> deleted</w:delText></w:r></w:del>'
        )  # fmt: skip
    )
    p.add_run(" end.")
    res = D.import_docx(_bytes(doc), cfg)
    assert "Keep inserted end." in res["markdown"] and "deleted" not in res["markdown"]
    assert "TRACKED_CHANGES" in _lost(res)


def test_footnote_marks_and_images_are_counted(cfg):
    doc = Document()
    p = doc.add_paragraph("A fact")
    p._p.append(parse_xml(f'<w:r {nsdecls("w")}><w:footnoteReference w:id="1"/></w:r>'))
    p.add_run(" more.")
    img = doc.add_paragraph("Picture: ")
    img._p.append(parse_xml(f"<w:r {nsdecls('w')}><w:drawing/></w:r>"))
    res = D.import_docx(_bytes(doc), cfg)
    assert "A fact more." in res["markdown"]  # no stray number
    lost = _lost(res)
    assert lost.get("FOOTNOTES") == 1 and lost.get("IMAGES") == 1


def test_hyperlinks_and_khmer(cfg):
    doc = Document()
    p = doc.add_paragraph("See ")
    r_id = doc.part.relate_to("https://example.org/a", RT.HYPERLINK, is_external=True)
    p._p.append(
        parse_xml(f'<w:hyperlink {nsdecls("w", "r")} r:id="{r_id}"><w:r><w:t>the site</w:t></w:r></w:hyperlink>')
    )
    doc.add_paragraph("អង្គរវត្តជាប្រាសាទ។")
    md = D.import_docx(_bytes(doc), cfg)["markdown"]
    assert "See [the site](https://example.org/a)" in md and "អង្គរវត្តជាប្រាសាទ។" in md


def test_odd_files(cfg):
    with pytest.raises(ServiceError) as e:
        D.import_docx(b"this is a renamed .doc file", cfg)
    assert e.value.code == "DOCX_UNREADABLE"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("hello.txt", "no document")
    with pytest.raises(ServiceError) as e:
        D.import_docx(buf.getvalue(), cfg)
    assert e.value.code == "DOCX_UNREADABLE"
    # a password-protected Word file is an OLE container, not a zip
    with pytest.raises(ServiceError) as e:
        D.import_docx(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\0" * 600, cfg)
    assert e.value.code == "DOCX_UNREADABLE"
    assert D.import_docx(_bytes(Document()), cfg) == {"markdown": "", "lost": []}


def test_size_caps(cfg):
    small = {**cfg, "maxBytes": 100}
    with pytest.raises(ServiceError) as e:
        D.import_docx(_bytes(Document()), small)
    assert e.value.code == "DOCX_TOO_LARGE"
    with pytest.raises(ServiceError) as e:
        D.export_docx("T", "x" * 2000, [], {**cfg, "maxMarkdownChars": 1000})
    assert e.value.code == "DOCX_TOO_LARGE"


# ---------------------------------------------------------------- export


PAGE_MD = """## Overview
Plain **bold**, *italic*, ~~strike~~ and a [link](https://example.org/x).

- one
  - two
    - three
- four

1. first
2. second

Middle paragraph.

1. again one

| Name | Value |
| --- | --- |
| a | 1 |

> A quote.

```
print("hi")
```

- [x] done
- [ ] open

### Deeper heading
អង្គរវត្តជាប្រាសាទ។
"""


def test_export_opens_in_python_docx(cfg):
    data = D.export_docx("My page", PAGE_MD, [{"n": 1, "title": "A source", "url": "https://example.org/s"}], cfg)
    doc = Document(io.BytesIO(data))
    styles = [(p.style.name, p.text) for p in doc.paragraphs]
    assert styles[0] == ("Title", "My page")
    assert ("Heading 1", "Overview") in styles and ("Heading 2", "Deeper heading") in styles
    names = {s for s, _ in styles}
    assert {"List Bullet", "List Bullet 2", "List Bullet 3", "List Number", "Quote"} <= names
    assert ("Heading 1", "Sources") in styles
    t = doc.tables[0]
    assert t.style.name == "Table Grid" and t.cell(0, 0).text == "Name"
    assert all(r.bold for r in t.cell(0, 0).paragraphs[0].runs)
    rels = [r.target_ref for r in doc.part.rels.values() if r.reltype.endswith("/hyperlink")]
    assert "https://example.org/x" in rels and "https://example.org/s" in rels
    code = next(p for p in doc.paragraphs if p.text == 'print("hi")')
    assert code.runs[0].font.name == cfg["monoFont"]
    assert any(p.text.startswith("☑") for p in doc.paragraphs) and any(p.text.startswith("☐") for p in doc.paragraphs)
    km = next(p for p in doc.paragraphs if "អង្គរ" in p.text).runs[0]._r
    fonts = km.find(qn("w:rPr")).find(qn("w:rFonts"))
    lang = km.find(qn("w:rPr")).find(qn("w:lang"))
    assert fonts.get(qn("w:cs")) == cfg["khmerFont"] and lang.get(qn("w:bidi")) == "km-KH"
    assert not any(
        n.startswith("word/fonts/") for n in zipfile.ZipFile(io.BytesIO(data)).namelist()
    )  # no embedded font


def test_numbered_lists_restart(cfg):
    data = D.export_docx("T", "1. a\n2. b\n\nText.\n\n1. c\n", [], cfg)
    doc = Document(io.BytesIO(data))
    nums = [p._p.pPr.numPr.numId.val for p in doc.paragraphs if p.style.name == "List Number"]
    assert len(nums) == 3 and nums[0] == nums[1] and nums[2] != nums[0]


def test_round_trip(cfg):
    data = D.export_docx("My page", PAGE_MD, [], cfg)
    res = D.import_docx(data, cfg)
    md = res["markdown"]
    assert md.startswith("# My page\n")
    for piece in [
        "## Overview",
        "### Deeper heading",
        "**bold**",
        "*italic*",
        "~~strike~~",
        "[link](https://example.org/x)",
        "- one\n  - two\n    - three\n- four",
        "1. first\n2. second",
        "1. again one",
        "| Name | Value |",
        "> A quote.",
        'print("hi")',
        "- [x] done\n- [ ] open",
        "អង្គរវត្តជាប្រាសាទ។",
    ]:
        assert piece in md, piece
    assert res["lost"] == []


# ---------------------------------------------------------------- endpoints


@pytest.fixture
def storage(tmp_path, monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "storage_dir", tmp_path)
    return tmp_path


def test_import_endpoint_and_path_checks(rules, storage):
    from app.main import app

    doc = Document()
    doc.add_heading("Hello", level=1)
    (storage / "users").mkdir()
    (storage / "users" / "a.docx").write_bytes(_bytes(doc))
    (storage / "users" / "bad.docx").write_bytes(b"not a zip")
    with TestClient(app) as c:
        assert c.post("/pages/docx-import", json={"path": "users/a.docx"}).status_code == 401
        ok = c.post("/pages/docx-import", headers=H, json={"path": "users/a.docx"})
        assert ok.status_code == 200 and ok.json() == {"markdown": "# Hello\n", "lost": []}
        for bad in ["../secret.docx", "/etc/a.docx", "users/a.txt", "", "users/../../x.docx"]:
            assert c.post("/pages/docx-import", headers=H, json={"path": bad}).status_code == 400, bad
        res = c.post("/pages/docx-import", headers=H, json={"path": "users/bad.docx"})
        assert res.status_code == 400 and res.json()["code"] == "DOCX_UNREADABLE"
        res = c.post("/pages/docx-import", headers=H, json={"path": "users/missing.docx"})
        assert res.json()["code"] == "DOCX_UNREADABLE"


def test_export_endpoint(rules):
    from app.main import app

    with TestClient(app) as c:
        res = c.post("/pages/docx-export", headers=H, json={"title": "T", "markdown": "## A\nText.", "sources": []})
        assert res.status_code == 200 and res.headers["content-type"].startswith(D.DOCX_MIME)
        assert Document(io.BytesIO(res.content)).paragraphs[0].text == "T"
