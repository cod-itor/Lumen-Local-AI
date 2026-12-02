"""Names a Khmer → English pivot must not lose (rules/harness.yaml → language.khmerNames, language.lossyPivot).

NLLB sometimes drops a proper name ("តើប្រាសាទអង្គរវត្តត្រូវបានសាងសង់នៅពេលណា?" → "When was the temple built?"), and
then the search and the model answer about some other temple. Code puts the name back, and tells when a pivot is
still too thin to be searched on its own.
"""

from __future__ import annotations

import re
from typing import Any

from app.rules.models import Rules

_SPACE = re.compile(r"[\s​‌‍]+")
_WORD = re.compile(r"[A-Za-z0-9][A-Za-z0-9'’-]*")


def _squash(text: str) -> str:
    return _SPACE.sub("", text)


def _cfg(r: Rules) -> dict[str, Any]:
    return r.harness.get("language") or {}


def names(text: str, r: Rules) -> list[tuple[str, list[str]]]:
    """The known names in a Khmer text, longest first, each once: (Khmer, [English forms])."""
    table = _cfg(r).get("khmerNames") or {}
    flat = _squash(text)
    found: list[tuple[str, list[str]]] = []
    taken: list[str] = []
    for km in sorted(table, key=lambda k: -len(_squash(str(k)))):
        key = _squash(str(km))
        if key and key in flat and not any(key in t for t in taken):  # "អង្គរ" inside "អង្គរវត្ត" is not a 2nd name
            forms = table[km] if isinstance(table[km], list) else [table[km]]
            found.append((str(km), [str(f) for f in forms if f]))
            taken.append(key)
    return found


def restore(original: str, pivot: str, r: Rules) -> tuple[str, list[str]]:
    """(the pivot with every missing name added in brackets, the names added). A name is there when any of its
    English forms is in the pivot (any case)."""
    low = pivot.casefold()
    missing = [forms[0] for _, forms in names(original, r) if forms and not any(f.casefold() in low for f in forms)]
    if not missing:
        return pivot, []
    body = pivot.rstrip()
    end = re.search(r"[?.!។]+$", body)  # inside the question ("… capital (Phnom Penh)?"): its search keeps it
    head, tail = (body[: end.start()].rstrip(), end.group(0)) if end else (body, "")
    return f"{head} ({', '.join(missing)}){tail}", missing


def _without_names(text: str, forms: list[str]) -> tuple[str, int]:
    """(the text without the given names, how many of them were in it)."""
    n = 0
    for f in sorted(forms, key=len, reverse=True):
        hit = re.compile(re.escape(f), re.IGNORECASE)
        if hit.search(text):
            n += 1
            text = hit.sub(" ", text)
    return text, n


def khmer_words(text: str, r: Rules) -> tuple[int, int]:
    """(all words, content words) of a Khmer text (khmercut; language.khmerStopWords are not content). A known
    name (language.khmerNames) counts as one content word, however many pieces the tokenizer makes of it."""
    flat = _squash(text)
    known = [km for km, _ in names(text, r)]
    for km in known:
        flat = flat.replace(_squash(km), " ")
    total, content = _count(flat, r)
    return total + len(known), content + len(known)


def _count(text: str, r: Rules) -> tuple[int, int]:
    try:
        import khmercut

        words = [w for w in khmercut.tokenize(_SPACE.sub(" ", text)) if w.strip() and re.search(r"\w", w)]
    except Exception:  # noqa: BLE001 — no tokenizer: about one word per 5 Khmer letters
        n = len(re.findall(r"[ក-៿]", text)) // 5
        return n, n
    stop = {str(w) for w in _cfg(r).get("khmerStopWords") or []}
    return len(words), sum(1 for w in words if w not in stop)


def lossy(original: str, english_query: str, r: Rules) -> bool:
    """The English query says clearly less than the Khmer question: it is not searched (language.lossyPivot)."""
    c = _cfg(r).get("lossyPivot") or {}
    found = names(original, r)
    low = english_query.casefold()
    if any(forms and not any(f.casefold() in low for f in forms) for _, forms in found):
        return True  # a known name is not in the English query
    drop = {str(w).casefold() for w in (r.harness["web"].get("retryDropWords") or [])}
    rest, n_names = _without_names(english_query, [f for _, forms in found for f in forms])
    en = n_names + sum(1 for w in _WORD.findall(rest) if w.casefold() not in drop)
    total, content = khmer_words(original, r)
    if content - en >= int(c.get("extraWords") or 2):
        return True
    return en <= int(c.get("shortPivotWords") or 2) and total >= int(c.get("longQuestionWords") or 6) and en < content
