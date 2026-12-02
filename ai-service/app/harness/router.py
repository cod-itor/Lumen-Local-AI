"""Router: pipeline, intents, notes and suggestions (HARNESS.md §5). Pure code, never calls a model."""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from app.harness.digits import KHMER_TO_ASCII
from app.rules.models import Rules

SUGGESTION_LABELS = {
    "TURN_ON_WEB_SEARCH": "Turn on web search",
    "VERIFY_WITH_WEB_SEARCH": "Check with web search",
    "OPEN_IMAGE_TAB": "Open the Image tab",
    "START_LEARNING_PATH": "Start a learning path",
    "UPLOAD_DOCUMENT": "Upload a document",
    "ASK_MY_DOCUMENTS": "Ask my documents",
    "SWITCH_TO_HOST_MODEL": "Try the host model",
}

_YEAR = re.compile(r"\b(19\d{2}|20\d{2}|21\d{2})\b")
_LEARN_PREFIX = re.compile(
    r"^\s*(please\s+)?(teach me( about)?|i want to learn( about)?|i'd like to learn( about)?|"
    r"help me learn( about)?)\s*",
    re.IGNORECASE,
)


def suggestion(kind: str, payload: dict[str, str] | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {"type": kind, "label": SUGGESTION_LABELS[kind]}
    if payload:
        out["payload"] = payload
    return out


@dataclass
class Routing:
    pipeline: str | None
    intents: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    suggestions: list[dict[str, Any]] = field(default_factory=list)

    def to_json(self) -> dict[str, Any]:
        return {"intents": self.intents, "notes": self.notes, "suggestions": self.suggestions}


def _matches(rules: Rules, intent: str, texts: list[str]) -> bool:
    return any(p.search(t) for p in rules.patterns.get(f"router.{intent}", []) for t in texts if t)


def pick_pipeline(task: str, tab: str | None, web_search: bool, web_enabled: bool) -> str | None:
    if task != "MESSAGE":
        return None
    if tab == "DOCS":
        return "RAG"
    if web_search and web_enabled:
        return "WEB"
    return "CHAT"


def route(
    rules: Rules,
    *,
    task: str,
    tab: str | None,
    web_search: bool,
    web_enabled: bool,
    original: str,
    model_input: str,
    current_year: int,
    math_detected: bool = False,
    web_fallback: str | None = None,
) -> Routing:
    """`web_fallback`: the turn asked for web search but none could be used — `NO_RESULTS` or `UNAVAILABLE`. It is
    answered as CHAT with a note that says the search was tried (router.notes.web_no_results / web_unavailable), in
    place of the current-info note, and no "turn on web search" suggestion."""
    r = Routing(pipeline=pick_pipeline(task, tab, web_search and not web_fallback, web_enabled))
    if task != "MESSAGE":
        return r
    cfg = rules.harness["router"]
    texts = [original, model_input]
    found: list[str] = []
    if math_detected:
        found.append("MATH")
    for intent in INTENTS:
        if _matches(rules, intent, texts):
            found.append(intent)
    if "CURRENT_INFO" not in found and any(
        int(y) >= current_year - cfg["recentYearWindow"] for t in texts for y in _YEAR.findall(t or "")
    ):
        found.append("CURRENT_INFO")
    if "CURRENT_INFO" in found and ({"DATETIME"} | set(POINTING_BACK)) & set(found):
        found.remove("CURRENT_INFO")  # DATETIME and messages about the chat itself suppress CURRENT_INFO
    if "GREETING" in found and len(original.split()) > 6:
        found.remove("GREETING")
    if "DOC_REFERENCE" in found and tab != "CHAT":
        found.remove("DOC_REFERENCE")
    r.intents = found

    notes: dict[str, str] = {}
    if web_fallback:
        notes["web_tried"] = cfg["notes"]["web_no_results" if web_fallback == "NO_RESULTS" else "web_unavailable"]
    elif "CURRENT_INFO" in found and r.pipeline == "CHAT":
        notes["current_info"] = cfg["notes"]["current_info"]
        if web_enabled:
            r.suggestions.append(suggestion("TURN_ON_WEB_SEARCH"))
    if "IMAGE_REQUEST" in found:
        notes["image_request"] = cfg["notes"]["image_request"]
        r.suggestions.append(suggestion("OPEN_IMAGE_TAB", {"request": original[:300]}))
    if "LEARNING_REQUEST" in found:
        goal = _LEARN_PREFIX.sub("", original).strip(" .?!") or original
        r.suggestions.append(suggestion("START_LEARNING_PATH", {"goal": goal[:200]}))
    if "DOC_REFERENCE" in found:
        notes["doc_reference"] = cfg["notes"]["doc_reference"]
        r.suggestions.append(suggestion("ASK_MY_DOCUMENTS"))
    if "GREETING" not in found:
        r.notes = [notes[k] for k in cfg["notePriority"] if k in notes][: cfg["notesMax"]]
    elif cfg["notes"].get("greeting"):
        r.notes = [cfg["notes"]["greeting"]]
    return r


_WORD = re.compile(r"[^\W\d_]+")


def _only_calculation(text: str, cfg: dict[str, Any]) -> bool:
    """True when no word is left after removing numbers, symbols and `web.skip.mathFillerWords`."""
    filler = {str(w).lower() for w in cfg.get("mathFillerWords") or []}
    return not [w for w in _WORD.findall(text.lower()) if w not in filler]


_TOOL_OF = {"MATH": "CALCULATOR", "DATETIME": "DATETIME"}  # the tool that answers an intent (harness/tools.py)
# Intents matched by rules/harness.yaml → router.intents, in this order.
INTENTS = (
    "DATETIME",
    "CURRENT_INFO",
    "IMAGE_REQUEST",
    "LEARNING_REQUEST",
    "DOC_REFERENCE",
    "GREETING",
    "CONVERSATION",
    "CHALLENGE",
    "SOURCE_REQUEST",
)
# Messages about the chat or the last answer, never the topic of a later follow-up.
POINTING_BACK = ("CONVERSATION", "CHALLENGE", "SOURCE_REQUEST")


def web_skip_reason(
    rules: Rules,
    intents: list[str],
    tool_results: list[dict[str, str]],
    texts: list[str],
    has_earlier_answer: bool,
    *,
    topic: str | None = None,
    topic_check: Callable[[str], tuple[list[str], list[dict[str, str]]]] | None = None,
    current_year: int | None = None,
    smart: bool = True,
) -> str | None:
    """The search decision for a chat turn that asked for web search (rules/harness.yaml → web.skip, web.search):
    None = search, else the reason the message is answered as CHAT. Search on a signal or a knowledge question;
    order in the yaml.

    `topic` is the earlier question; `topic_check(topic)` gives its intents and tool results (CHALLENGE and
    SOURCE_REQUEST are decided on it). A year from `current_year - router.recentYearWindow` on is a signal."""
    web = rules.harness["web"]
    cfg = web.get("skip") or {}
    texts = [t for t in texts if t]
    year_from = current_year - int(rules.harness["router"]["recentYearWindow"]) if current_year else None

    def signal(ts: list[str]) -> bool:
        return _signal(rules, ts, year_from)

    if any(i in intents for i in cfg.get("forceWith") or []):
        if not (has_earlier_answer and topic):
            return "NO_EARLIER_ANSWER"
        t_intents, t_tools = topic_check(topic) if topic_check else ([], [])
        if "SOURCE_REQUEST" in intents or signal(texts):  # "source?", "are you sure? I think that's old"
            reason = _hard_skip(rules, t_intents, t_tools, [topic])
        else:
            reason = _hard_skip(rules, t_intents, t_tools, [topic]) or _soft_skip(rules, t_intents, t_tools, [topic])
        return f"TOPIC_{reason}" if reason else None
    min_numbers = int((web.get("search") or {}).get("calculationMinNumbers") or 99)
    for t in texts:  # "what is 15 × 4 and what is the gold price today": a later question that needs a search
        if len(_NUMBER.findall(t)) >= min_numbers:
            continue  # a pasted worksheet with several questions about its own numbers
        for p in rules.patterns.get("web.skip.secondQuestion", []):
            m = p.search(t)
            tail = t[m.start() :] if m else ""
            if not tail or _calculation(rules, tail):
                continue
            if signal([tail]):
                return None
            never = any(p.search(x) for p in rules.patterns.get("web.search.never", []) for x in texts)
            if not never and any(p.search(tail) for p in rules.patterns.get("web.search.secondQuestionKnowledge", [])):
                return None  # "… and who wrote Hamlet?"; "… and explain each step" stays a calculation
    for i in cfg.get("intents") or []:
        if i in intents:
            return i
    if any(p.search(t) for p in rules.patterns.get("web.search.never", []) for t in texts):
        return "NOT_NEEDED"
    if any(p.search(t) for p in rules.patterns.get("web.search.request", []) for t in texts):
        return None  # an explicit search request or a link
    back_q = has_earlier_answer and any(
        p.search(t) for p in rules.patterns.get("web.search.knowledgeNotAfterAnswer", []) for t in texts
    )
    if has_earlier_answer and topic and not back_q and _topic_searches(rules, topic, topic_check, signal, smart):
        if any(p.search(t) for p in rules.patterns.get("web.search.moreAboutTopic", []) for t in texts):
            return None  # "tell me more" about a question that searches: search it again for new information
        from app.web.evidence import continues

        if any(continues(t, rules) for t in texts):
            return None  # "and germany?", "right now", "how tall is it": the query is resolved against the topic
    if has_earlier_answer and any(
        p.search(t) for k in ("web.skip", "router.followUpPatterns") for p in rules.patterns.get(k, []) for t in texts
    ):
        return "FOLLOW_UP"
    reason = _hard_skip(rules, intents, tool_results, texts)
    if reason:
        return reason
    if signal(texts):
        return None  # fresh or local facts
    back = has_earlier_answer and any(
        p.search(t) for p in rules.patterns.get("web.search.knowledgeNotAfterAnswer", []) for t in texts
    )
    if not back and any(
        p.search(_cleaned(rules, t)) for p in rules.patterns.get("web.search.knowledge", []) for t in texts
    ):
        # a knowledge question: searched only when it is specific (rules panel "Search only when needed" off: always)
        return knowledge_tier(rules, texts) if smart else None
    if not back and any(p.search(t) for p in rules.patterns.get("web.search.nameOnly", []) for t in texts):
        return None  # a bare proper name: a lookup
    return "NO_SIGNAL"


def _topic_searches(
    rules: Rules,
    topic: str,
    topic_check: Callable[[str], tuple[list[str], list[dict[str, str]]]] | None,
    signal: Callable[[list[str]], bool],
    smart: bool = True,
) -> bool:
    """The earlier question would itself be searched: a signal or a knowledge question, and none of its own skips."""
    t_intents, t_tools = topic_check(topic) if topic_check else ([], [])
    if _hard_skip(rules, t_intents, t_tools, [topic]) or _soft_skip(rules, t_intents, t_tools, [topic]):
        return False
    return signal([topic]) or (
        any(p.search(_cleaned(rules, topic)) for p in rules.patterns.get("web.search.knowledge", []))
        and (not smart or knowledge_tier(rules, [topic]) is None)
    )


# ---------------------------------------------------------------- the tier of a knowledge question (web.tiers)


def skip_code(reason: str, rules: Rules) -> str:
    """The reason a turn was answered from the model, as the code the UI shows (web.tiers.reasonCodes):
    KNOWN_TOPIC, SMALL_TALK, WRITING_OR_ADVICE, MATHS, DATE, FOLLOW_UP, CONVERSATION, …"""
    codes = (rules.harness["web"].get("tiers") or {}).get("reasonCodes") or {}
    base = reason.removeprefix("TOPIC_")
    return str(codes.get(base) or codes.get("default") or base)


_LATIN = re.compile(r"[A-Za-z]")
_KHMER = re.compile(r"[\u1780-\u17ff]")
_CAPITALISED = re.compile(r"(?<=[\w,;:] )[A-Z][a-z'’-]{2,}")
_SUFFIXES = ("'s", "’s", "ies", "es", "s", "ed", "ing")


def _tier_words(rules: Rules, key: str) -> set[str]:
    return {str(w).casefold() for w in (rules.harness["web"].get("tiers") or {}).get(key) or []}


def _known(word: str, known: set[str]) -> bool:
    w = word.casefold().strip("'’")
    if w in known or w.isdigit():
        return True
    for s in _SUFFIXES:
        if w.endswith(s) and len(w) - len(s) >= 2 and (w[: -len(s)] in known or w[: -len(s)] + "e" in known):
            return True
    return w.endswith("ies") and w[:-3] + "y" in known


def specific_words(rules: Rules, text: str) -> list[str]:
    """The content words of an English question that are neither common words nor well-known names (web.tiers):
    the specific names a model may not know well ("vann molyvann", "ielts", "blendspace")."""
    from app.web.evidence import _content, _light, _tokens

    known = _tier_words(rules, "common") | _tier_words(rules, "knownNames") | _tier_words(rules, "local")
    known |= {str(w).casefold() for w in (rules.harness.get("chatState") or {}).get("genericWords") or []}
    text = _cleaned(rules, text)
    for p in rules.patterns.get("web.tiers.concept", []) + rules.patterns.get("web.tiers.fact", []):
        text = p.sub(" ", text)
    words = [re.sub(r"[^\w'’-]", "", w) for w in _content(rules, _tokens(_light(text, rules)))]
    return [w for w in words if len(w) > 1 and not _known(w, known)]


def _local(rules: Rules, texts: list[str]) -> bool:
    local = _tier_words(rules, "local")
    names = (rules.harness.get("language") or {}).get("khmerNames") or {}
    for t in texts:
        low = t.casefold()
        if any(re.search(rf"\b{re.escape(w)}\b", low) for w in local):
            return True
        if any(k in t for k in names):
            return True
    return False


def knowledge_tier(rules: Rules, texts: list[str]) -> str | None:
    """A knowledge question no signal searched (rules/harness.yaml → web.tiers): None = search, "KNOWN_TOPIC" =
    answered from the model. A local thing searches. A fact question (who / when / how many …) searches when it names
    something specific; a concept question (what is / explain / why / how does …) only with a specific number or a
    specific name written with a capital inside the sentence (any other question is weighed like a concept). A Khmer
    question without its English pivot searches its facts (the words cannot be weighed) and answers its concepts."""
    texts = [t for t in texts if t and t.strip()]
    if _local(rules, texts):
        return None
    fact = any(p.search(_cleaned(rules, t)) for p in rules.patterns.get("web.tiers.fact", []) for t in texts)
    latin = [t for t in texts if _LATIN.search(t)]
    if fact:
        if not latin:
            return None
        return None if any(specific_words(rules, t) for t in latin) else "KNOWN_TOPIC"
    if any(p.search(t) for p in rules.patterns.get("web.tiers.specificNumber", []) for t in texts):
        return None
    for t in latin:
        rare = {w.casefold() for w in specific_words(rules, t)}
        if any(m.group(0).casefold() in rare for m in _CAPITALISED.finditer(t)):
            return None
    return "KNOWN_TOPIC"


def _cleaned(rules: Rules, text: str) -> str:
    for p in rules.patterns.get("web.search.ignore", []):
        text = p.sub(" ", text)
    return text


_KHMER_DIGITS = KHMER_TO_ASCII


def _signal(rules: Rules, texts: list[str], year_from: int | None = None) -> bool:
    pats = rules.patterns.get("web.search.signals", []) + rules.patterns.get("web.search.request", [])
    for t in texts:
        c = _cleaned(rules, t)
        if any(p.search(c) for p in pats):
            return True
        if year_from and any(int(y) >= year_from for y in _YEAR.findall(c.translate(_KHMER_DIGITS))):
            return True  # "who won the world cup 2026"
    return False


_NUMBER = re.compile(r"[0-9០-៩]+(?:[.,][0-9០-៩]+)*")
_LETTERS = re.compile(r"[^\W\d_]+")


def _calculation(rules: Rules, text: str) -> bool:
    """A calculation on numbers the user gave (rules/harness.yaml → web.search.calculation…)."""
    scfg = rules.harness["web"].get("search") or {}
    if any(p.search(text) for p in rules.patterns.get("web.search.calculation", [])):
        return True
    n = len(_NUMBER.findall(text))
    if n >= int(scfg.get("calculationMinNumbers") or 99):
        return True
    words = {str(w).lower() for w in scfg.get("calculationWords") or []}
    low = text.lower()
    has_word = bool(words & set(_LETTERS.findall(low))) or any(w in low for w in words if not w.isascii())
    return n >= 2 and has_word


def _hard_skip(rules: Rules, intents: list[str], tool_results: list[dict[str, str]], texts: list[str]) -> str | None:
    """A calculation or a date the app computes."""
    cfg = rules.harness["web"].get("skip") or {}
    for i in cfg.get("withToolResult") or []:
        mine = [t for t in tool_results if t.get("tool") == _TOOL_OF.get(i)]
        if i == "DATETIME":  # "Current date and time" is always there: it answers only a question about now
            now_q = any(p.search(t) for p in rules.patterns.get("web.skip.datetimeNow", []) for t in texts)
            mine = [t for t in mine if now_q or not str(t.get("input", "")).startswith("Current date")]
        if i == "MATH" and not any(_only_calculation(t, cfg) for t in texts):
            mine = []  # "20% of the population of Cambodia": the calculator cannot know the population
        if i in intents and mine:
            return i
    if any(_calculation(rules, t) for t in texts):
        return "CALCULATION"
    if "MATH" in intents and any(t.get("tool") == "UNIT" for t in tool_results):
        return "CALCULATION"  # a unit conversion the app computed (harness/tools.find_conversions)
    return None


def _soft_skip(rules: Rules, intents: list[str], tool_results: list[dict[str, str]], texts: list[str]) -> str | None:
    """Skip reasons for an earlier question that is checked again: its own skip intents and `never` patterns."""
    cfg = rules.harness["web"].get("skip") or {}
    for i in cfg.get("intents") or []:
        if i in intents:
            return i
    if any(p.search(t) for p in rules.patterns.get("web.search.never", []) for t in texts):
        return "NOT_NEEDED"
    return None
