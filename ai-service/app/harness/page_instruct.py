"""A chat message beside an open page in mode EDIT (docs/API_CONTRACT.md §6.13 "Chat link", PageInstruction): code
turns it into one target and one job, or a fixed question back. No model call; the page text is never given to the
model here. Patterns: rules/harness.yaml → pages.instruction; replies: rules/guardrails.yaml → pages."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from app.harness.pages import _code_mask, title_from_about
from app.rules.loader import Rules

_KEY = "pages.instruction"
_WORD = re.compile(r"\w+", re.UNICODE)


@dataclass
class Outcome:
    """`instruction` set: action INSTRUCT. Otherwise `reply` names the fixed text (ASK_TARGET) and `chips` says whether
    the section chips go with it."""

    action: str  # INSTRUCT | ASK_TARGET
    instruction: dict[str, Any] | None = None
    reply: str | None = None
    chips: bool = True
    reason: str = ""
    extra: dict[str, Any] = field(default_factory=dict)


def _cfg(r: Rules) -> dict[str, Any]:
    return (r.harness.get("pages") or {}).get("instruction") or {}


def _pats(r: Rules, key: str) -> list[re.Pattern[str]]:
    return r.patterns.get(f"{_KEY}.{key}", [])


def _search(r: Rules, key: str, texts: list[str]) -> re.Match[str] | None:
    for t in texts:
        for p in _pats(r, key):
            m = p.search(t)
            if m:
                return m
    return None


def word_count(markdown: str) -> int:
    """Words a reader sees: Markdown marks, link targets, code fences and image syntax left out; a Khmer run without
    spaces counts as one word per run (as an editor would)."""
    t = re.sub(r"```.*?```", " ", markdown, flags=re.S)
    t = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", t)
    t = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", t)
    t = re.sub(r"[#*_`>|~-]+", " ", t)
    return len(re.findall(r"[\w\u1780-\u17ff][\w\u1780-\u17ff'’.,]*", t))


def sections(markdown: str) -> list[tuple[int, str, str]]:
    """(index, title, body) by the section rule: a section starts at a line beginning `## ` outside code fences;
    the text before the first is section 0 (title ""), listed only when it has text."""
    lines = markdown.split("\n")
    mask = _code_mask(lines)
    out: list[tuple[int, str, list[str]]] = [(0, "", [])]
    for ln, code in zip(lines, mask, strict=True):
        if not code and ln.startswith("## "):
            out.append((len(out), ln[3:].strip(), []))
        else:
            out[-1][2].append(ln)
    res = [(i, t, "\n".join(b).strip()) for i, t, b in out]
    return res if res[0][2] else res[1:]


def _words(s: str, stop: set[str]) -> set[str]:
    return {w for w in (x.casefold() for x in _WORD.findall(s)) if w not in stop and len(w) > 1}


def _by_title(name: str, secs: list[tuple[int, str, str]], r: Rules, *, named: bool = False) -> int | None:
    """The best section by word overlap of at least `minTitleOverlap`: the share of the heading's words found in the
    message, or for a named part ("the costs section", `named`) the share of the name's words found in the heading."""
    c = _cfg(r)
    stop = {str(w).casefold() for w in c.get("titleStopWords") or []}
    want = _words(name, stop)
    if not want:
        return None
    best, best_score = None, 0.0
    for i, title, _ in secs:
        have = _words(title, stop)
        if not have:
            continue
        score = len(want & have) / len(want if named else have)
        if score > best_score:
            best, best_score = i, score
    return best if best_score >= float(c.get("minTitleOverlap", 0.6)) else None


def _ordinal(texts: list[str], secs: list[tuple[int, str, str]], r: Rules) -> tuple[bool, int | None]:
    """(named, index): an ordinal next to a section word. Counts the `##` sections (1 = the first heading); section 0
    counts as the first when it has text and no heading came first."""
    if not _search(r, "sectionWord", texts):
        return False, None
    for n, _ in (_cfg(r).get("ordinals") or {}).items():
        if _search(r, f"ordinals.{n}", texts):
            k = int(n)
            if not secs:
                return True, None
            if k == -1:
                return True, secs[-1][0]
            return True, secs[k - 1][0] if k <= len(secs) else None
    return False, None


def _named_part(texts: list[str], secs: list[tuple[int, str, str]], r: Rules) -> tuple[bool, int | None]:
    """'the introduction' / 'the conclusion': a heading that matches, else section 0 for the introduction."""
    for name in _cfg(r).get("namedParts") or {}:
        if not _search(r, f"part.{name}", texts):
            continue
        for i, title, _ in secs:
            if title and any(p.search(title) for p in _pats(r, f"partHeading.{name}")):
                return True, i
        if name == "intro" and secs and secs[0][0] == 0:
            return True, 0
        return True, None
    return False, None


def _find_section(texts: list[str], secs: list[tuple[int, str, str]], r: Rules) -> tuple[bool, int | None]:
    """(a part was named, its index or None when the page has no such part)."""
    named, idx = _ordinal(texts, secs, r)
    if named:
        return named, idx
    named, idx = _named_part(texts, secs, r)
    if named:
        return named, idx
    m = _search(r, "namedSection", texts)
    if m and not _search(r, "thisSection", texts) and not _search(r, "wholePage", texts):
        # "simplify the language in the costs section": the name is what follows the last the / my
        name = re.split(r"\b(?:the|my)\s+", m.group("name"), flags=re.IGNORECASE)[-1]
        return True, _by_title(name, secs, r, named=True)
    if _search(r, "wholePage", texts):
        return False, None
    for t in texts:  # a heading's own words in the message ("shorten the history of Angkor")
        idx = _by_title(t, secs, r)
        if idx is not None:
            return True, idx
    return False, None


def _op(texts: list[str], r: Rules) -> str | None:
    for op in _cfg(r).get("order") or []:
        if _search(r, f"ops.{op}", texts):
            return str(op)
    return None


def _tone(texts: list[str], r: Rules) -> str:
    for name in _cfg(r).get("tones") or {}:
        if _search(r, f"tones.{name}", texts):
            return str(name)
    return "SIMPLE"


def _translate_to(texts: list[str], page_language: str, r: Rules) -> str:
    for name in _cfg(r).get("translateTo") or {}:
        if _search(r, f"translateTo.{name}", texts):
            return str(name)
    return "EN" if page_language == "KM" else "KM"


def _runs(op: str, scope: str) -> str:
    if op == "TRANSLATE":
        return "TRANSLATE"
    if op == "CONTINUE":
        return "PAGE_CONTINUE"
    if op == "ADD_SECTION":
        return "PAGE_SECTION"
    return "PAGE_EDIT"


def _after_for_new(secs: list[tuple[int, str, str]], r: Rules) -> int | str:
    """END, but before a trailing Conclusion / Summary / References / Sources heading."""
    tails = {str(t).casefold() for t in _cfg(r).get("tailHeadings") or []}
    k = len(secs)
    while k > 0 and secs[k - 1][1] and secs[k - 1][1].strip(" .:").casefold() in tails:
        k -= 1
    if k == len(secs):
        return "END"
    return secs[k - 1][0] if k > 0 else 0


def classify(original: str, english: str, open_page: dict[str, Any], page_language: str, r: Rules) -> Outcome | None:
    """None: not an instruction (a normal chat answer, no `page` event). Order: see rules/harness.yaml."""
    texts = [t for t in dict.fromkeys([original.strip(), (english or "").strip()]) if t]
    if not texts:
        return None
    md = str(open_page.get("markdown") or "")
    if _search(r, "pageWordCount", texts):  # answered by code from the page itself (QA 3)
        return Outcome(
            "ASK_TARGET", reply="page_word_count", chips=False, reason="PAGE_FACT", extra={"n": word_count(md)}
        )
    if _search(r, "pageSectionCount", texts):
        titles = [t for _, t, _ in sections(md) if t]
        return Outcome(
            "ASK_TARGET",
            reply="page_section_count" if titles else "page_no_sections",
            chips=False,
            reason="PAGE_FACT",
            extra={"n": len(titles), "titles": ", ".join(titles[:12])},
        )
    if _search(r, "pageQuestion", texts):
        return Outcome("ASK_TARGET", reply="page_question", chips=False, reason="PAGE_QUESTION")
    if _search(r, "deleteSection", texts):  # "delete the costs section": never a rewrite that pretends to delete
        return Outcome("ASK_TARGET", reply="cant_delete", chips=False, reason="DELETE")
    add = _search(r, "addSection", texts)
    op = "ADD_SECTION" if add else _op(texts, r)
    custom = op is None and bool(_search(r, "customVerbs", texts))
    if op is None and not custom:
        return None
    if _search(r, "notInstruction", texts) and not add:
        return None
    if op == "TRANSLATE" and _search(r, "quotedText", texts):  # "translate 'good morning' to Khmer"
        return None
    if _search(r, "contradictions", texts):
        return Outcome("ASK_TARGET", reply="contradicts", reason="CONTRADICTS")
    op = op or "CUSTOM"
    secs = sections(str(open_page.get("markdown") or ""))
    text = original.strip()
    # pages.open.section: the section the person picked from the "which part?" chips (0 = the text before the first
    # `## `, the first `## ` = 1; checked by the backend). A section that exists is the target, for every op.
    picked = open_page.get("section")
    picked = picked if isinstance(picked, int) and not isinstance(picked, bool) else None
    if picked is not None and not any(i == picked for i, _, _ in secs):
        picked = None
    # with no selection, an edit must point at the page ("improve my study habits" is chat)
    if (
        picked is None
        and not open_page.get("hasSelection")
        and op not in ("CONTINUE", "ADD_SECTION")
        and not _search(r, "pageRef", texts)
        and not _find_section(texts, secs, r)[0]
    ):
        return None

    def made(scope: str, **target: Any) -> Outcome:
        ins: dict[str, Any] = {"op": op, "text": text, "target": {"scope": scope, **target}, "runs": _runs(op, scope)}
        if op == "TONE":
            ins["tone"] = _tone(texts, r)
        if op == "TRANSLATE":
            ins["target"]["translateTo"] = _translate_to(texts, page_language, r)
        return Outcome("INSTRUCT", instruction=ins, reason=scope)

    def section(idx: int) -> Outcome:
        title = next((t for i, t, _ in secs if i == idx), "")
        return made("SECTION", sectionIndex=idx, **({"sectionTitle": title} if title else {}))

    # (5 before 1) "continue" always writes at the cursor: a selection cannot be continued
    if op == "CONTINUE":
        return made("CURSOR")
    # (1) a selection is the target
    if open_page.get("hasSelection"):
        return made("SELECTION")
    # (2) add a section about X [after Y]
    if add:
        about = add.group("about")
        after: int | str = _after_for_new(secs, r)
        for key, place in (("newSectionEnd", "END"), ("newSectionStart", 0)):
            m = next((m for p in _pats(r, key) if (m := p.search(about))), None)
            if m and m.start() > 0:  # "… called Climate Change at the end": the place words leave the title
                after, about = place, about[: m.start()]
                break
        for p in _pats(r, "afterSection"):
            m = p.search(about)
            if m:
                named, idx = _find_section([f"the {m.group('ref')}"], secs, r)
                if named and idx is None:
                    return Outcome("ASK_TARGET", reply="part_missing", reason="PART_MISSING")
                if idx is not None:
                    after, about = idx, about[: m.start()]
                break
        title = title_from_about(about, r)
        return made("NEW_SECTION", afterSection=after, newTitle=title)
    # (2b) the section picked from the which-part chips: before the named, whole-page, cursor and ask rules
    # (Frontend 2026-12-02: "rewrite my page so it mentions the monsoon" → chip "Costs" → asked which part again)
    if picked is not None:
        return section(picked)
    # (3) a named section
    if _search(r, "thisSection", texts) and isinstance(open_page.get("cursorSection"), int):
        return section(int(open_page["cursorSection"]))
    named, idx = _find_section(texts, secs, r)
    if named:
        return section(idx) if idx is not None else Outcome("ASK_TARGET", reply="part_missing", reason="PART_MISSING")
    # (4) the whole page, only for the page-wide jobs
    if _search(r, "wholePage", texts):
        c = _cfg(r)
        if op in (c.get("pageScopeOps") or []) and len(secs) <= int(c.get("maxChunks", 12)):
            return made("PAGE")
        return Outcome("ASK_TARGET", reply="one_part", reason="WHOLE_PAGE")
    # (6) the cursor's section; a free-form change is never applied on a guess
    cur = open_page.get("cursorSection")
    if isinstance(cur, int) and op != "CUSTOM" and any(i == cur for i, _, _ in secs):
        return section(cur)
    return Outcome("ASK_TARGET", reply="ask_target", reason="ASK_TARGET")


def chips(open_page: dict[str, Any], r: Rules) -> list[dict[str, Any]]:
    """PAGE_SECTION suggestions, one per section (section 0 under the page title)."""
    page_id = str(open_page.get("id") or "")
    n = int(_cfg(r).get("maxChips", 8))
    out = []
    for i, title, _ in sections(str(open_page.get("markdown") or ""))[:n]:
        label = title or str(open_page.get("title") or "").strip() or "Introduction"
        out.append(
            {
                "type": "PAGE_SECTION",
                "label": label,
                "payload": {"pageId": page_id, "sectionIndex": str(i), "title": label},
            }
        )
    return out


def page_event(
    outcome: Outcome,
    *,
    open_page: dict[str, Any],
    output_language: str,
    context: dict[str, Any],
    guard_events: list[dict[str, Any]],
    r: Rules,
) -> dict[str, Any]:
    """The terminal `page` event (action INSTRUCT or ASK_TARGET) with the fixed reply in the output language."""
    from app.guard.engine import texts

    pair = texts(r, outcome.reply or "instruct", "pages")
    context["page"] = {"action": outcome.action, "reason": outcome.reason}
    content = pair["KM"] if output_language == "KM" else pair["EN"]
    for k, v in outcome.extra.items():  # page facts: {n}, {titles}
        if isinstance(v, (int, str)):
            content = content.replace("{" + k + "}", str(v))
    ev: dict[str, Any] = {
        "action": outcome.action,
        "content": content,
        "originalContent": None,
        "translations": {},
        "suggestions": chips(open_page, r) if outcome.action == "ASK_TARGET" and outcome.chips else [],
        "context": context,
        "guardEvents": guard_events,
    }
    if outcome.instruction is not None:
        ev["instruction"] = outcome.instruction
        context["page"]["op"] = outcome.instruction["op"]
    return ev
