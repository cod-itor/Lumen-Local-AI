"""A connected conversation (rules/harness.yaml → chatState; owner 2026-12-02: "the conversation should be connected to
each other so it doesn't lose its context"). Pure code, never a model call.

- `own_subject`: the words of a message that name something; a message without them continues the chat's topic.
- `state` / `block`: the small CONVERSATION SO FAR block every chat turn carries (topic, last question, the opening of
  the last answer, the open page). After a topic change it holds the new topic only, so no fact of the old one leaks.
- `follow_up_query`: the search words of a resolved follow-up (the topic plus what the message adds).
- `answers_ask_about` / `page_web_request`: the reply to "What should the document be about?" and "add more
  information from the web in there" about a page.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from app.rules.models import Rules

_KM = re.compile(r"[ក-៿]")
_KM_STRIP = re.compile(r"[\s​.,!?។៕៖\"'“”()\-:;]+")


def _cfg(r: Rules) -> dict[str, Any]:
    return r.harness.get("chatState") or {}


def _set(r: Rules, key: str) -> set[str]:
    return {str(w).casefold() for w in _cfg(r).get(key) or []}


def own_subject(text: str, r: Rules) -> list[str]:
    """The words that name a subject: not the search drop words, pronouns, time words or `chatState.genericWords`.
    A number counts ("what about 2020"). Khmer text: whatever is left after the `kmGeneric` words."""
    from app.web.evidence import _content, _light, _tokens

    if _KM.search(text):
        km_generic = sorted({str(x) for x in _cfg(r).get("kmGeneric") or []}, key=len, reverse=True)
        latin = own_subject(re.sub(r"[\u1780-\u17ff]+", " ", text), r) if re.search(r"[A-Za-z0-9]", text) else []
        return [t for t in _km_words(text) if not _all_generic(t, km_generic)] + latin
    generic = _set(r, "genericWords")
    words = _content(r, _tokens(_light(text, r)))
    return [w for w in words if w.casefold().strip("'’") not in generic and (len(w) > 1 or w.isdigit())]


def _km_words(text: str) -> list[str]:
    try:
        import khmercut

        words = khmercut.tokenize(text)
    except Exception:  # noqa: BLE001 - no tokenizer: whitespace words
        words = text.split()
    return [w for w in (_KM_STRIP.sub("", x) for x in words) if _KM.search(w)]


def _all_generic(word: str, generic: list[str]) -> bool:
    """The word is made only of generic words ("ដាក់ព័ត៌មាន" = put + information)."""
    if not word:
        return True
    return any(word.startswith(g) and _all_generic(word[len(g) :], generic) for g in generic)


def not_follow_up(text: str, r: Rules) -> bool:
    """Thanks, greetings, yes/no: answered as they are, never read as "more about the topic"."""
    return any(p.search(text) for p in r.patterns.get("chatState.notFollowUp", []))


def has_cue(text: str, r: Rules) -> bool:
    """The message asks for something about an earlier subject ("tell me more", "why?", "add more in there")."""
    cues = _set(r, "askTopicCues")
    low = text.casefold()
    return any(c in low for c in cues if _KM.search(c)) or any(t in cues for t in re.findall(r"[a-z]+", low))


def continues_topic(original: str, english: str, r: Rules) -> bool:
    """No subject of its own (checked on the person's text; a Khmer message on its own text, not the pivot) and not
    thanks / a greeting: the message continues the chat's topic."""
    text = original if _KM.search(original) else (english or original)
    if not text.strip() or not_follow_up(original, r) or not_follow_up(english or "", r):
        return False
    return not own_subject(text, r)


def needs_topic(original: str, english: str, r: Rules) -> bool:
    """A message that continues something but the chat has nothing to continue: ask, never call the model."""
    return continues_topic(original, english, r) and has_cue(original + " " + (english or ""), r)


def follow_up_query(topic: str, original: str, english: str, r: Rules) -> str:
    """The topic plus what the message adds ("spring boot application" + "add more information in there, from the
    website" → "spring boot application"; + "examples" → "spring boot application examples")."""
    from app.web.evidence import _clean, _content, _light, _question_part, _tokens, strip_frames

    base = _clean(_question_part(strip_frames(topic, r), r)[0], r) or topic.strip()
    text = english if _KM.search(original) else original
    have = {t.casefold() for t in _tokens(base)}
    keep = {"example", "examples", "history", "uses", "advantages", "disadvantages", "types", "features", "news"}
    extra = [
        t for t in _content(r, _tokens(_light(text or "", r))) if t.casefold() in keep and t.casefold() not in have
    ]
    return " ".join([base, *extra]).strip()


# ---------------------------------------------------------------- the state block


@dataclass
class State:
    topic: str | None
    last_question: str | None
    gist: str | None
    page: dict[str, Any] | None


def _plain(text: str) -> str:
    out = []
    for line in text.split("\n"):
        s = line.strip()
        if not s or s.startswith(("```", "|", "#")):
            continue
        s = re.sub(r"^(?:[-*+]|\d+[.)])\s+", "", s)
        out.append(re.sub(r"\s*\[\d+(?:,\s*\d+)*\]|\*\*|__|`", "", s))
    return " ".join(out)


def gist(answer: str, r: Rules) -> str | None:
    """The first `gistSentences` sentences of an answer, without Markdown or citations, cut to `gistMaxChars`."""
    c = _cfg(r)
    text = _plain(answer or "")
    if not text:
        return None
    parts = re.split(r"(?<=[.!?។])\s+", text)
    g = " ".join(parts[: int(c.get("gistSentences", 2))]).strip()
    limit = int(c.get("gistMaxChars", 320))
    return g if len(g) <= limit else g[:limit].rsplit(" ", 1)[0] + " …"


def page_of(req: dict[str, Any], topic: str | None, r: Rules) -> dict[str, Any] | None:
    """The page this chat talks about: the docked page (mode EDIT), else a page made in this chat (its fixed reply is
    in the history; its title is the topic it was made from)."""
    from app.guard.engine import texts

    pages = req.get("pages") if isinstance(req.get("pages"), dict) else {}
    open_ = pages.get("open") if isinstance(pages.get("open"), dict) else None
    if open_:
        return {"title": str(open_.get("title") or topic or ""), "id": open_.get("id")}
    made = set()
    for key in ("from_answer", "from_chat", "page_created"):
        try:
            pair = texts(r, key, "pages")
        except (KeyError, TypeError):
            continue
        made |= {pair["EN"].strip(), pair["KM"].strip()}
    for m in reversed(req.get("history") or []):
        if str(m.get("role") or "").lower() == "assistant" and str(m.get("content") or "").strip() in made:
            return {"title": topic or "", "id": None}
    return None


def state(req: dict[str, Any], topic: str | None, *, stand_alone: bool, question: str, r: Rules) -> State:
    """Built by code each turn. A stand-alone question (a new subject) starts a new topic: only that topic and the
    page are kept, never the last answer's facts."""
    history = req.get("history") or []
    page = page_of(req, topic, r)
    if stand_alone or not topic:  # a new subject: the question is the topic; nothing of the earlier one comes along
        return State(topic=None, last_question=None, gist=None, page=page)
    users = [str(m.get("content") or "") for m in history if str(m.get("role") or "").lower() == "user"]
    answers = [str(m.get("content") or "") for m in history if str(m.get("role") or "").lower() == "assistant"]
    last_q = users[-1].strip() if users else None
    return State(
        topic=_one_line(topic, r),
        last_question=_one_line(last_q, r) if last_q and last_q.strip() != topic.strip() else None,
        gist=gist(answers[-1], r) if answers else None,
        page=page,
    )


def _one_line(text: str | None, r: Rules) -> str | None:
    if not text:
        return None
    from app.harness.pages import one_line

    return one_line(text, int(_cfg(r).get("topicMaxChars", 160))) or None


def block(st: State, r: Rules) -> str | None:
    c = _cfg(r)
    lines = []
    if st.topic:
        lines.append(f"- Topic: {st.topic}")
    if st.last_question:
        lines.append(f"- Last question: {st.last_question}")
    if st.gist:
        from app.harness.pages import one_line

        lines.append(f"- Last answer began: {one_line(st.gist, int(c.get('gistMaxChars', 320)))}")
    if st.page and (st.page.get("title") or st.topic):
        lines.append(f'- Open page: "{_one_line(str(st.page.get("title") or st.topic), r)}"')
    if not lines:
        return None
    out = str(c.get("label") or "CONVERSATION SO FAR:") + "\n" + "\n".join(lines)
    limit = int(c.get("maxChars", 700))
    return out if len(out) <= limit else out[:limit].rsplit("\n", 1)[0]


# ---------------------------------------------------------------- pages in the conversation


def page_web_request(original: str, english: str, req: dict[str, Any], topic: str | None, r: Rules) -> bool:
    """ "add more information in there, go find more from the website" while a page is open or after one was made."""
    texts = [t for t in dict.fromkeys([original, english or ""]) if t]
    if not any(p.search(t) for p in r.patterns.get("pages.intent.webResearch", []) for t in texts):
        return False
    return page_of(req, topic, r) is not None


def answers_ask_about(original: str, english: str, req: dict[str, Any], r: Rules) -> str | None:
    """The message right after the fixed "What should the document be about?": its topic, or None (another kind of
    message: a cancel, a question, a long message, or no subject)."""
    from app.guard.engine import texts
    from app.harness import pages

    history = req.get("history") or []
    last = next((m for m in reversed(history) if str(m.get("role") or "").lower() == "assistant"), None)
    pair = texts(r, "ask_about", "pages")
    if last is None or str(last.get("content") or "").strip() not in (pair["EN"].strip(), pair["KM"].strip()):
        return None
    reply = (pages.cfg(r).get("intent") or {}).get("askAboutReply") or {}
    text = original.strip()
    if not text or any(p.search(text) for p in r.patterns.get("pages.intent.askAboutCancel", [])):
        return None
    if pages._asks_how(text, r) or text.endswith(("?", "？")):
        return None
    if len(text.split()) > int(reply.get("maxWords", 12)) or not own_subject(text, r):
        return None
    return text.strip(" .!")


def ask_topic_event(
    output_language: str, context: dict[str, Any], guard_events: list[dict[str, Any]], r: Rules
) -> dict[str, Any]:
    """ "tell me more" with nothing before it: a fixed question back (event `answer`), never model text."""
    from app.guard.engine import texts

    pair = texts(r, "ask_topic", "conversation")
    context["pipeline"] = "CHAT"
    context["conversation"] = {"action": "ASK_TOPIC"}
    return {
        "content": pair["KM"] if output_language == "KM" else pair["EN"],
        "originalContent": None,
        "translations": {},
        "sources": [],
        "fromMessageId": None,
        "context": context,
        "guardEvents": guard_events,
    }
