"""Word files for Pages (docs/API_CONTRACT.md §6.13 "AI service, internal"): .docx → page Markdown and page Markdown →
.docx. No model and no database; python-docx only. Settings: rules/harness.yaml → pages.docx.

The page dialect is small (headings, paragraphs, bold, italic, strike, inline code, links, lists to three levels with
task items, GFM tables, fenced code, quotes), so it is parsed here by a small parser instead of a Markdown library.

Import rules: the Title style (or else the first Heading 1) becomes the page title, written as the first line `# Title`;
the body is shifted so its top heading level becomes `##` (sections are `## ` lines, contract rule R5). Tracked changes
are taken as accepted. What cannot be kept is left out and counted in `lost` ("IMAGES:2").
"""

from __future__ import annotations

import io
import re
import zipfile
from collections import Counter
from dataclasses import dataclass, field
from typing import Any

from app.errors import ServiceError

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
M = "http://schemas.openxmlformats.org/officeDocument/2006/math"
MC = "http://schemas.openxmlformats.org/markup-compatibility/2006"
HYPERLINK_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink"
DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_KHMER = re.compile(r"[ក-៿᧠-᧿]")


def _w(tag: str) -> str:
    return f"{{{W}}}{tag}"


def unreadable(msg: str = "This Word file cannot be read.") -> ServiceError:
    return ServiceError("DOCX_UNREADABLE", msg, 400)


def too_large(msg: str = "This Word file is too large.") -> ServiceError:
    return ServiceError("DOCX_TOO_LARGE", msg, 413)


# ================================================================ import: .docx → Markdown


@dataclass
class _Block:
    kind: str  # title | heading | para | item | quote | table | code
    text: str = ""
    level: int = 0
    ordered: bool = False
    rows: list[list[str]] = field(default_factory=list)


class _Importer:
    def __init__(self, doc: Any) -> None:
        self.doc = doc
        self.lost: Counter[str] = Counter()
        self.rels = doc.part.rels
        self.formats = self._num_formats()
        self.styles = {s.style_id: s for s in doc.styles if getattr(s, "style_id", None)}

    # ---- numbering: numId → ilvl → bullet?
    def _num_formats(self) -> dict[tuple[str, int], bool]:
        out: dict[tuple[str, int], bool] = {}
        try:
            numbering = self.doc.part.numbering_part.element
        except Exception:  # noqa: BLE001 — a document without lists
            return out
        abstract: dict[str, dict[int, bool]] = {}
        for an in numbering.findall(_w("abstractNum")):
            lv: dict[int, bool] = {}
            for lvl in an.findall(_w("lvl")):
                fmt = lvl.find(_w("numFmt"))
                lv[int(lvl.get(_w("ilvl")) or 0)] = fmt is not None and fmt.get(_w("val")) == "bullet"
            abstract[str(an.get(_w("abstractNumId")))] = lv
        for num in numbering.findall(_w("num")):
            aid = num.find(_w("abstractNumId"))
            if aid is None:
                continue
            for ilvl, bullet in abstract.get(str(aid.get(_w("val"))), {}).items():
                out[(str(num.get(_w("numId"))), ilvl)] = bullet
        return out

    def _style_name(self, p: Any) -> str:
        ps = p.find(_w("pPr"))
        sid = None if ps is None or ps.find(_w("pStyle")) is None else ps.find(_w("pStyle")).get(_w("val"))
        st = self.styles.get(sid) if sid else None
        return str(st.name) if st is not None else ""

    def _num_pr(self, p: Any) -> tuple[str, int | None] | None:
        ps = p.find(_w("pPr"))
        num = ps.find(_w("numPr")) if ps is not None else None
        if num is None:  # numbering given by the paragraph style (List Bullet, List Number)
            sid = None if ps is None or ps.find(_w("pStyle")) is None else ps.find(_w("pStyle")).get(_w("val"))
            st = self.styles.get(sid) if sid else None
            spr = st.element.find(_w("pPr")) if st is not None else None
            num = spr.find(_w("numPr")) if spr is not None else None
        if num is None or num.find(_w("numId")) is None:
            return None
        nid = str(num.find(_w("numId")).get(_w("val")))
        if nid == "0":
            return None
        ilvl_el = num.find(_w("ilvl"))
        return nid, int(ilvl_el.get(_w("val"))) if ilvl_el is not None else None

    # ---- inline content
    def inline(self, el: Any, link: str | None = None) -> list[tuple[str, frozenset[str], str | None]]:
        """(text, formats, link) pieces of a paragraph or one of its containers."""
        out: list[tuple[str, frozenset[str], str | None]] = []
        for ch in el:
            tag = ch.tag
            if tag == _w("r"):
                out += self._run(ch, link)
            elif tag == _w("hyperlink"):
                rid = ch.get(f"{{{R}}}id")
                target = None
                if rid and rid in self.rels and self.rels[rid].is_external:
                    target = self.rels[rid].target_ref
                out += self.inline(ch, target or link)
            elif tag in (_w("ins"), _w("moveTo")):
                self.lost["TRACKED_CHANGES"] += 1
                out += self.inline(ch, link)
            elif tag in (_w("del"), _w("moveFrom")):
                self.lost["TRACKED_CHANGES"] += 1
            elif tag in (_w("smartTag"), _w("customXml"), _w("fldSimple"), _w("sdt"), _w("sdtContent")):
                out += self.inline(ch, link)
            elif tag in (f"{{{M}}}oMath", f"{{{M}}}oMathPara"):
                self.lost["EQUATIONS"] += 1
            elif tag == _w("commentRangeStart"):
                self.lost["COMMENTS"] += 1
            elif tag == f"{{{MC}}}AlternateContent":
                self._drawing(ch)
        return out

    def _drawing(self, el: Any) -> None:
        xml = el.xml if hasattr(el, "xml") else ""
        if "txbxContent" in xml:
            self.lost["TEXT_BOXES"] += 1
        else:
            self.lost["IMAGES"] += 1

    def _run(self, r: Any, link: str | None) -> list[tuple[str, frozenset[str], str | None]]:
        rpr = r.find(_w("rPr"))
        fmt: set[str] = set()
        if rpr is not None:
            for tag, name in (("b", "b"), ("i", "i"), ("strike", "s"), ("dstrike", "s")):
                e = rpr.find(_w(tag))
                if e is not None and e.get(_w("val")) not in ("0", "false", "none"):
                    fmt.add(name)
            fonts = rpr.find(_w("rFonts"))
            if fonts is not None and re.search(r"courier|consolas|mono|menlo", str(fonts.get(_w("ascii")) or ""), re.I):
                fmt.add("code")
            styled = any(
                rpr.find(_w(t)) is not None for t in ("u", "color", "highlight", "sz", "shd", "vertAlign", "caps")
            )
            if styled and link is None:  # a link's own colour and underline are kept as the link
                self.lost["FORMATTING"] += 1
        out: list[tuple[str, frozenset[str], str | None]] = []
        frozen = frozenset(fmt)
        for ch in r:
            tag = ch.tag
            if tag == _w("t"):
                out.append((ch.text or "", frozen, link))
            elif tag == _w("tab"):
                out.append((" ", frozen, link))
            elif tag in (_w("br"), _w("cr")):
                if ch.get(_w("type")) not in ("page", "column"):
                    out.append(("\n", frozen, link))
            elif tag == _w("noBreakHyphen"):
                out.append(("-", frozen, link))
            elif tag in (_w("footnoteReference"), _w("endnoteReference")):
                self.lost["FOOTNOTES"] += 1
            elif tag == _w("commentReference"):
                pass
            elif tag in (_w("drawing"), _w("pict")) or tag == f"{{{MC}}}AlternateContent":
                self._drawing(ch)
            elif tag == _w("object"):
                self.lost["EMBEDDED_OBJECTS"] += 1
        return out

    # ---- blocks
    def blocks(self) -> list[_Block]:
        out: list[_Block] = []
        self._walk(self.doc.element.body, out)
        return out

    def _walk(self, parent: Any, out: list[_Block]) -> None:
        for el in parent:
            if el.tag == _w("p"):
                b = self._para(el)
                if b is not None:
                    out.append(b)
            elif el.tag == _w("tbl"):
                out += self._table(el)
            elif el.tag in (_w("sdt"), _w("sdtContent"), _w("customXml")):
                self._walk(el, out)

    def _para(self, p: Any) -> _Block | None:
        pieces = self.inline(p)
        text = render_inline(pieces)
        style = self._style_name(p)
        words = [x for x in pieces if x[0].strip()]
        if words and all("code" in f for _, f, _ in words) and not re.match(r"(?i)^(heading|title)", style):
            return _Block("code", "".join(t for t, _, _ in pieces))  # a monospace paragraph: a line of code
        m = re.match(r"(?i)^heading\s*([1-9])$", style)
        if style.lower() == "title":
            return _Block("title", plain(text)) if text.strip() else None
        if m:
            return _Block("heading", plain(text), level=int(m.group(1))) if text.strip() else None
        if not text.strip():
            return None
        num = self._num_pr(p)
        if num is not None or style.lower().startswith(("list bullet", "list number", "list paragraph")):
            lm = re.search(r"(\d)$", style)
            style_level = int(lm.group(1)) - 1 if lm else 0  # "List Bullet 2" is level 1
            if num is not None:
                bullet = self.formats.get((num[0], num[1] or 0), True)
                level = num[1] if num[1] is not None else style_level
            else:
                bullet = not style.lower().startswith("list number")
                level = style_level
            return _Block("item", text.strip(), level=min(level, 2), ordered=not bullet)
        if "quote" in style.lower():
            return _Block("quote", text.strip())
        return _Block("para", text.strip())

    def _cell(self, tc: Any) -> str:
        parts: list[str] = []
        for el in tc:
            if el.tag == _w("p"):
                t = render_inline(self.inline(el)).strip()
                if t:
                    parts.append(t)
            elif el.tag == _w("tbl"):
                self.lost["NESTED_TABLES"] += 1
                for tr in el.iter(_w("tc")):
                    t = " ".join(
                        render_inline(self.inline(p)).strip() for p in tr.iter(_w("p")) if self.inline(p)
                    ).strip()
                    if t:
                        parts.append(t)
            elif el.tag in (_w("sdt"), _w("sdtContent")):
                parts.append(self._cell(el))
        return re.sub(r"\s+", " ", " ".join(x for x in parts if x)).replace("|", "\\|").strip()

    def _table(self, tbl: Any) -> list[_Block]:
        rows: list[list[str]] = []
        for tr in tbl.findall(_w("tr")):
            row: list[str] = []
            for tc in tr.findall(_w("tc")):
                pr = tc.find(_w("tcPr"))
                span = 1
                vmerge = None
                if pr is not None:
                    gs = pr.find(_w("gridSpan"))
                    span = int(gs.get(_w("val")) or 1) if gs is not None else 1
                    vm = pr.find(_w("vMerge"))
                    vmerge = None if vm is None else (vm.get(_w("val")) or "continue")
                text = "" if vmerge == "continue" else self._cell(tc)
                if span > 1 or vmerge:
                    self.lost["MERGED_CELLS"] += 1
                row += [text] + [""] * (span - 1)
            rows.append(row)
        rows = [r_ for r_ in rows if any(c.strip() for c in r_)] or []
        if not rows:
            return []
        if len({len(r_) for r_ in rows}) != 1:  # ragged: the text as paragraphs
            return [_Block("para", " ".join(c for c in r_ if c)) for r_ in rows if any(r_)]
        return [_Block("table", rows=rows)]

    def headers_footers(self) -> None:
        n = 0
        for s in self.doc.sections:
            for part in (s.header, s.footer, s.first_page_header, s.first_page_footer, s.even_page_header):
                try:
                    if not part.is_linked_to_previous and any(p.text.strip() for p in part.paragraphs):
                        n += 1
                except Exception:  # noqa: BLE001, S112 — a broken header part is skipped
                    continue
        if n:
            self.lost["HEADERS_FOOTERS"] += n


def _escape(text: str) -> str:
    text = text.replace("\\", "\\\\").replace("`", "\\`").replace("*", "\\*")
    return re.sub(r"(?<!\w)_|_(?!\w)", r"\\_", text)


def render_inline(pieces: list[tuple[str, frozenset[str], str | None]]) -> str:
    """Pieces with the same formats and link are joined; markers never wrap the spaces at their edges."""
    groups: list[list[Any]] = []
    for text, fmt, link in pieces:
        if not text:
            continue
        if groups and groups[-1][1] == fmt and groups[-1][2] == link:
            groups[-1][0] += text
        else:
            groups.append([text, fmt, link])
    out: list[str] = []
    for text, fmt, link in groups:
        lines = text.split("\n")
        rendered: list[str] = []
        for line in lines:
            core = line.strip()
            if not core:
                rendered.append(line)
                continue
            lead, trail = line[: len(line) - len(line.lstrip())], line[len(line.rstrip()) :]
            if "code" in fmt:
                body = f"`{core}`" if "`" not in core else f"`` {core} ``"
            else:
                body = _escape(core)
                if "s" in fmt:
                    body = f"~~{body}~~"
                if "i" in fmt:
                    body = f"*{body}*"
                if "b" in fmt:
                    body = f"**{body}**"
            if link:
                body = f"[{body}]({link})"
            rendered.append(lead + body + trail)
        out.append("  \n".join(rendered))
    return "".join(out)


def plain(md: str) -> str:
    """A heading or title: no inline markers (headings carry plain text)."""
    t = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", md)
    t = re.sub(r"\*\*|~~|(?<!\\)\*|`", "", t)
    return re.sub(r"\s+", " ", t.replace("\\", "")).strip()


def _to_markdown(blocks: list[_Block]) -> str:
    title = next((b.text for b in blocks if b.kind == "title"), None)
    body = [b for b in blocks if b.kind != "title"]
    if title is None:
        first_h1 = next((i for i, b in enumerate(body) if b.kind == "heading" and b.level == 1), None)
        if first_h1 is not None:
            title = body[first_h1].text
            body = body[:first_h1] + body[first_h1 + 1 :]
    levels = [b.level for b in body if b.kind == "heading"]
    shift = 2 - min(levels) if levels else 0
    lines: list[str] = []
    prev: _Block | None = None
    counters: dict[int, int] = {}
    for b in body:
        list_break = prev is not None and prev.kind == "item" and b.kind == "item" and b.level == 0
        list_break = list_break and prev.ordered != b.ordered  # type: ignore[union-attr]
        if b.kind != "item" or (prev is not None and prev.kind != "item") or list_break:
            counters = {}
        if b.kind == "code" and prev is not None and prev.kind == "code":
            lines.insert(len(lines) - 1, b.text)  # one fence for consecutive code lines
            prev = b
            continue
        if lines and (not (b.kind == "item" and prev is not None and prev.kind == "item") or list_break):
            lines.append("")
        if b.kind == "heading":
            lines.append("#" * max(2, min(6, b.level + shift)) + " " + b.text)
        elif b.kind == "item":
            counters = {k: v for k, v in counters.items() if k <= b.level}
            counters[b.level] = counters.get(b.level, 0) + 1
            marker = f"{counters[b.level]}." if b.ordered else "-"
            text = re.sub(r"^☐\s*", "[ ] ", re.sub(r"^☑\s*", "[x] ", b.text))  # task boxes back to task items
            pad = "   " * b.level if b.ordered else "  " * b.level
            lines.append(f"{pad}{marker} {text}")
        elif b.kind == "code":
            lines += ["```", b.text, "```"]
        elif b.kind == "quote":
            lines += [f"> {ln}" for ln in b.text.split("\n")]
        elif b.kind == "table":
            width = len(b.rows[0])
            head = [re.sub(r"^\*\*(.*)\*\*$", r"\1", c) for c in b.rows[0]]  # the header row's own bold
            lines.append("| " + " | ".join(head) + " |")
            lines.append("|" + "|".join([" --- "] * width) + "|")
            lines += ["| " + " | ".join(r_) + " |" for r_ in b.rows[1:]]
        else:
            lines.append(b.text)
        prev = b
    md = "\n".join(lines).strip()
    if title:
        md = f"# {title}\n\n{md}".strip()
    return md + ("\n" if md else "")


def import_docx(data: bytes, cfg: dict[str, Any]) -> dict[str, Any]:
    """bytes of a .docx → {markdown, lost}. Raises DOCX_UNREADABLE / DOCX_TOO_LARGE."""
    import docx  # python-docx

    if len(data) > int(cfg.get("maxBytes", 25 * 1024 * 1024)):
        raise too_large()
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            if sum(i.file_size for i in z.infolist()) > int(cfg.get("maxUncompressedBytes", 100 * 1024 * 1024)):
                raise too_large()
            if "word/document.xml" not in z.namelist():
                raise unreadable()
        doc = docx.Document(io.BytesIO(data))
    except ServiceError:
        raise
    except Exception as e:  # noqa: BLE001 — encrypted (OLE), a renamed .doc, a corrupt zip or broken XML
        raise unreadable() from e
    imp = _Importer(doc)
    try:
        blocks = imp.blocks()
        imp.headers_footers()
    except Exception as e:  # noqa: BLE001
        raise unreadable() from e
    md = _to_markdown(blocks)
    if len(md) > int(cfg.get("maxMarkdownChars", 300000)):
        raise too_large("This Word file has more text than a page can hold.")
    order = list(cfg.get("lostOrder") or [])
    keys = sorted(imp.lost, key=lambda k: order.index(k) if k in order else len(order))
    return {"markdown": md, "lost": [k if imp.lost[k] == 1 else f"{k}:{imp.lost[k]}" for k in keys]}


# ================================================================ the page Markdown dialect


@dataclass
class MdBlock:
    kind: str  # heading | para | item | quote | table | code | rule
    text: str = ""
    level: int = 0
    ordered: bool = False
    task: str | None = None  # " " or "x"
    rows: list[list[str]] = field(default_factory=list)
    lines: list[str] = field(default_factory=list)


_FENCE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")
_HEAD = re.compile(r"^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$")
_ITEM = re.compile(r"^(\s*)([-*+]|\d{1,9}[.)])\s+(?:\[([ xX])\]\s+)?(.*)$")
_RULE_ROW = re.compile(r"^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$")
_HR = re.compile(r"^\s{0,3}([-*_])(\s*\1){2,}\s*$")


def split_row(line: str) -> list[str]:
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|") and not s.endswith("\\|"):
        s = s[:-1]
    cells, cur, code, i = [], "", False, 0
    while i < len(s):
        c = s[i]
        if c == "\\" and i + 1 < len(s) and s[i + 1] == "|":
            cur += "|"
            i += 2
            continue
        if c == "`":
            code = not code
        if c == "|" and not code:
            cells.append(cur.strip())
            cur = ""
        else:
            cur += c
        i += 1
    cells.append(cur.strip())
    return cells


def parse_blocks(md: str) -> list[MdBlock]:
    lines = md.replace("\r\n", "\n").split("\n")
    out: list[MdBlock] = []
    i = 0
    para: list[str] = []

    def flush() -> None:
        if para:
            text = ""
            for j, ln in enumerate(para):
                hard = ln.endswith("  ") or ln.endswith("\\")
                text += ln.rstrip(" \\") if hard else ln.strip()
                if j < len(para) - 1:
                    text += "\n" if hard else " "
            out.append(MdBlock("para", text.strip()))
            para.clear()

    while i < len(lines):
        line = lines[i]
        fm = _FENCE.match(line)
        if fm:
            flush()
            mark = fm.group(1)
            body: list[str] = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith(mark[0] * len(mark)):
                body.append(lines[i])
                i += 1
            out.append(MdBlock("code", lines=body))
            i += 1
            continue
        if not line.strip():
            flush()
            i += 1
            continue
        hm = _HEAD.match(line)
        if hm:
            flush()
            out.append(MdBlock("heading", hm.group(2), level=len(hm.group(1))))
            i += 1
            continue
        if _HR.match(line):
            flush()
            out.append(MdBlock("rule"))
            i += 1
            continue
        if line.lstrip().startswith("|") and i + 1 < len(lines) and _RULE_ROW.match(lines[i + 1]):
            flush()
            rows = [split_row(line)]
            i += 2
            while i < len(lines) and lines[i].lstrip().startswith("|"):
                rows.append(split_row(lines[i]))
                i += 1
            width = len(rows[0])
            out.append(MdBlock("table", rows=[(r_ + [""] * width)[:width] for r_ in rows]))
            continue
        im = _ITEM.match(line)
        if im and not para:
            indent = len(im.group(1).replace("\t", "    "))
            level = min(2, indent // 2 if not im.group(2)[0].isdigit() else indent // 3)
            text = im.group(4)
            i += 1
            while i < len(lines) and lines[i].strip() and lines[i].startswith(" ") and not _ITEM.match(lines[i]):
                text += " " + lines[i].strip()
                i += 1
            out.append(MdBlock("item", text.strip(), level=level, ordered=im.group(2)[0].isdigit(), task=im.group(3)))
            continue
        if line.lstrip().startswith(">"):
            flush()
            quote: list[str] = []
            while i < len(lines) and lines[i].lstrip().startswith(">"):
                quote.append(re.sub(r"^\s*>\s?", "", lines[i]))
                i += 1
            out.append(MdBlock("quote", "\n".join(quote).strip()))
            continue
        para.append(line)
        i += 1
    flush()
    return out


_INLINE = re.compile(
    r"(?P<code>`+)(?P<ctext>.+?)(?P=code)"
    r"|\[(?P<ltext>(?:[^\[\]]|\[[^\]]*\])+)\]\((?P<url>[^)\s]+)(?:\s+\"[^\"]*\")?\)"
    r"|<(?P<auto>https?://[^>\s]+)>"
    r"|\*\*(?P<b1>.+?)\*\*|__(?P<b2>.+?)__"
    r"|~~(?P<s>.+?)~~"
    r"|\*(?P<i1>[^*\s](?:.*?[^*\s])?)\*|(?<!\w)_(?P<i2>[^_\s](?:.*?[^_\s])?)_(?!\w)"
    r"|\\(?P<esc>[\\`*_{}\[\]()#+\-.!|~>])",
    re.DOTALL,
)


def parse_inline(
    text: str, fmt: frozenset[str] = frozenset(), link: str | None = None
) -> list[tuple[str, frozenset[str], str | None]]:
    out: list[tuple[str, frozenset[str], str | None]] = []
    pos = 0
    for m in _INLINE.finditer(text):
        if m.start() > pos:
            out.append((text[pos : m.start()], fmt, link))
        g = m.groupdict()
        if g["code"]:
            out.append((g["ctext"].strip() if g["ctext"].startswith(" ") else g["ctext"], fmt | {"code"}, link))
        elif g["ltext"] is not None:
            out += parse_inline(g["ltext"], fmt, g["url"])
        elif g["auto"]:
            out.append((g["auto"], fmt, g["auto"]))
        elif g["b1"] is not None or g["b2"] is not None:
            out += parse_inline(g["b1"] if g["b1"] is not None else g["b2"], fmt | {"b"}, link)
        elif g["s"] is not None:
            out += parse_inline(g["s"], fmt | {"s"}, link)
        elif g["i1"] is not None or g["i2"] is not None:
            out += parse_inline(g["i1"] if g["i1"] is not None else g["i2"], fmt | {"i"}, link)
        elif g["esc"]:
            out.append((g["esc"], fmt, link))
        pos = m.end()
    if pos < len(text):
        out.append((text[pos:], fmt, link))
    return out


# ================================================================ export: Markdown → .docx


def _khmer_run(run: Any, font: str) -> None:
    """A run with Khmer letters: a complex-script font and the Khmer language; the font is named, never embedded."""
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    rpr = run._r.get_or_add_rPr()
    fonts = rpr.find(qn("w:rFonts"))
    if fonts is None:
        fonts = OxmlElement("w:rFonts")
        rpr.insert(0, fonts)
    fonts.set(qn("w:cs"), font)
    fonts.set(qn("w:hint"), "cs")
    lang = rpr.find(qn("w:lang"))
    if lang is None:
        lang = OxmlElement("w:lang")
        rpr.append(lang)
    lang.set(qn("w:bidi"), "km-KH")


class _Exporter:
    def __init__(self, cfg: dict[str, Any]) -> None:
        import docx

        self.cfg = cfg
        self.doc = docx.Document()
        self.mono = str(cfg.get("monoFont") or "Courier New")
        self.khmer = str(cfg.get("khmerFont") or "Noto Sans Khmer")
        boxes = list(cfg.get("taskBoxes") or ["☐", "☑"])
        self.box_open, self.box_done = boxes[0], boxes[1]
        self.list_num: int | None = None  # numId of the current numbered list (a new one restarts at 1)
        self._ids: dict[str, str] = {}
        self._sect = self.doc.element.body.sectPr
        sec = self.doc.sections[0]
        self._width = sec.page_width - sec.left_margin - sec.right_margin

    def par(self, style: str | None = None) -> Any:
        """A new paragraph with a built-in style. The style id is looked up once: python-docx looks a style name up
        by scanning every style on each call (a 256 KB page took 14 s)."""
        from docx.oxml import OxmlElement
        from docx.text.paragraph import Paragraph

        el = OxmlElement("w:p")  # placed straight before w:sectPr: Document.add_paragraph searches the whole body
        self._sect.addprevious(el)
        p = Paragraph(el, self.doc._body)
        if style:
            if style not in self._ids:
                self._ids[style] = self.doc.styles[style].style_id
            p._p.style = self._ids[style]
        return p

    def runs(self, par: Any, text: str, extra: frozenset[str] = frozenset()) -> None:
        for piece, fmt, link in parse_inline(text, extra):
            if not piece:
                continue
            for k, part in enumerate(piece.split("\n")):
                if k:
                    par.add_run().add_break()
                if not part:
                    continue
                if link:
                    self._link(par, part, link, fmt)
                else:
                    self._style(par.add_run(part), fmt)

    def _style(self, run: Any, fmt: frozenset[str]) -> None:
        if "b" in fmt:  # set only when on: an empty w:rPr per run made a 256 KB page a second slower
            run.bold = True
        if "i" in fmt:
            run.italic = True
        if "s" in fmt:
            run.font.strike = True
        if "code" in fmt:
            run.font.name = self.mono
        if _KHMER.search(run.text):
            _khmer_run(run, self.khmer)

    def _link(self, par: Any, text: str, url: str, fmt: frozenset[str]) -> None:
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn
        from docx.shared import RGBColor

        rid = par.part.relate_to(url, HYPERLINK_REL, is_external=True)
        h = OxmlElement("w:hyperlink")
        h.set(qn("r:id"), rid)
        run = par.add_run(text)
        self._style(run, fmt)
        run.font.underline = True
        run.font.color.rgb = RGBColor(0x05, 0x63, 0xC1)
        h.append(run._r)
        par._p.append(h)

    def _numbered(self, par: Any, level: int, new_list: bool) -> None:
        """List Number paragraphs: each list gets its own w:num over the style's abstract numbering, so it starts at
        1 again."""
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn

        numbering = self.doc.part.numbering_part.element
        if new_list or self.list_num is None:
            style = self.doc.styles["List Number"].element
            spr = style.find(qn("w:pPr"))
            base = spr.find(qn("w:numPr")).find(qn("w:numId")).get(qn("w:val"))
            src = next(n for n in numbering.findall(qn("w:num")) if n.get(qn("w:numId")) == base)
            abstract = src.find(qn("w:abstractNumId")).get(qn("w:val"))
            nid = max(int(n.get(qn("w:numId"))) for n in numbering.findall(qn("w:num"))) + 1
            num = OxmlElement("w:num")
            num.set(qn("w:numId"), str(nid))
            a = OxmlElement("w:abstractNumId")
            a.set(qn("w:val"), abstract)
            num.append(a)
            for lv in range(3):
                ov = OxmlElement("w:lvlOverride")
                ov.set(qn("w:ilvl"), str(lv))
                so = OxmlElement("w:startOverride")
                so.set(qn("w:val"), "1")
                ov.append(so)
                num.append(ov)
            numbering.append(num)
            self.list_num = nid
        ppr = par._p.get_or_add_pPr()
        npr = OxmlElement("w:numPr")
        il = OxmlElement("w:ilvl")
        il.set(qn("w:val"), str(level))
        ni = OxmlElement("w:numId")
        ni.set(qn("w:val"), str(self.list_num))
        npr.append(il)
        npr.append(ni)
        ppr.append(npr)

    def build(self, title: str, markdown: str, sources: list[dict[str, Any]]) -> bytes:
        blocks = parse_blocks(markdown)
        if blocks and blocks[0].kind == "heading" and blocks[0].level == 1:
            first = blocks.pop(0)
            title = title or plain(first.text)
        if title.strip():
            self._khmer_par(self._text(self.par("Title"), plain(title)))
        prev: MdBlock | None = None
        for b in blocks:
            new_list = prev is None or prev.kind != "item" or (prev.ordered != b.ordered and prev.level == b.level)
            if b.kind == "heading":
                self._khmer_par(self._text(self.par(f"Heading {max(1, min(6, b.level - 1))}"), plain(b.text)))
            elif b.kind == "para":
                self.runs(self.par(), b.text)
            elif b.kind == "quote":
                self.runs(self.par("Quote"), b.text)
            elif b.kind == "item":
                lv = min(2, b.level)
                if b.ordered:
                    par = self.par("List Number" if lv == 0 else f"List Number {lv + 1}")
                    if lv == 0:  # a nested level keeps its own style numbering (List Number 2 / 3)
                        self._numbered(par, lv, new_list)
                else:
                    par = self.par("List Bullet" if lv == 0 else f"List Bullet {lv + 1}")
                text = b.text
                if b.task is not None:
                    text = f"{self.box_done if b.task.lower() == 'x' else self.box_open} {text}"
                self.runs(par, text)
            elif b.kind == "code":
                for ln in b.lines or [""]:
                    par = self.par("No Spacing")
                    run = par.add_run(ln)
                    run.font.name = self.mono
            elif b.kind == "table":
                self._table(b.rows)
            if b.kind != "item":
                self.list_num = None
            prev = b
        if sources:
            self.par("Heading 1").add_run("Sources")
            self.list_num = None
            for k, s in enumerate(sources):
                par = self.par("List Number")
                self._numbered(par, 0, k == 0)
                label = str(s.get("title") or s.get("url") or "").strip()
                self.runs(par, label + (" — " if s.get("url") and label != s.get("url") else ""))
                if s.get("url"):
                    self._link(par, str(s["url"]), str(s["url"]), frozenset())
        buf = io.BytesIO()
        self.doc.save(buf)
        return buf.getvalue()

    @staticmethod
    def _text(par: Any, text: str) -> Any:
        if text:
            par.add_run(text)
        return par

    def _khmer_par(self, par: Any) -> None:
        for run in par.runs:
            if _KHMER.search(run.text):
                _khmer_run(run, self.khmer)

    def _table(self, rows: list[list[str]]) -> None:
        from docx.oxml.table import CT_Tbl
        from docx.table import Table

        el = CT_Tbl.new_tbl(len(rows), len(rows[0]), self._width)  # before w:sectPr, like the paragraphs
        self._sect.addprevious(el)
        table = Table(el, self.doc._body)
        if "Table Grid" not in self._ids:
            self._ids["Table Grid"] = self.doc.styles["Table Grid"].style_id
        table._tbl.tblStyle_val = self._ids["Table Grid"]
        for ri, (row, tr) in enumerate(zip(rows, table.rows, strict=True)):
            for cell, tc in zip(row, tr.cells, strict=True):
                self.runs(tc.paragraphs[0], cell, frozenset({"b"}) if ri == 0 else frozenset())
        self.par()


def export_docx(title: str, markdown: str, sources: list[dict[str, Any]], cfg: dict[str, Any]) -> bytes:
    if len(markdown) > int(cfg.get("maxMarkdownChars", 300000)):
        raise too_large("This page is too large to export.")
    return _Exporter(cfg).build(title or "", markdown or "", sources or [])
