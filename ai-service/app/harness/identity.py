"""Questions about Lumen itself ("who made you", "are you ChatGPT", "what can you do", "can you speak Khmer", "do you
remember", "are you online"; EN and KM) get a fixed answer written by code from rules and this turn's facts, no
model call (owner 2026-12-02: "who made you" → "Meta AI"; "what can you do" hit the instruction-leak guard).

The answer: Lumen is a local AI learning assistant; it runs the model <name> on <this computer / your browser / your
Ollama>; the model was trained by its own maker (named only when known) and Lumen is the harness around it; and what
it can do today, from the real feature flags. Two to four sentences, no headings. Rules: rules/harness.yaml → identity.
"""

from __future__ import annotations

from typing import Any

from app.rules.models import Rules

KINDS = ("MAKER", "MODEL", "WHO", "CAPABILITIES", "KHMER", "MEMORY", "ONLINE")


def cfg(r: Rules) -> dict[str, Any]:
    return r.harness.get("identity") or {}


def kind(original: str, english: str, r: Rules) -> str | None:
    """The kind of question about Lumen, or None. The whole message must be the question (anchored patterns)."""
    for k in KINDS:
        for p in r.patterns.get(f"identity.{k}", []):
            if p.search(original.strip()) or (english and p.search(english.strip())):
                return k
    return None


def maker(model: str, r: Rules) -> str | None:
    m = model.casefold()
    for key, name in (cfg(r).get("makers") or {}).items():
        if str(key).casefold() in m:
            return str(name)
    return None


def features_text(flags: dict[str, bool], lang: str, r: Rules) -> str:
    """What Lumen can do today: always-on items, then the installed ones, joined by the language's list words."""
    f = cfg(r).get("features") or {}
    items = [str((x.get(lang) or x.get("EN")) or "") for x in f.get("always") or []]
    for name, x in (f.get("whenOn") or {}).items():
        if flags.get(name):
            items.append(str(x.get(lang) or x.get("EN") or ""))
    items = [i for i in items if i]
    if not items:
        return ""
    joins = (cfg(r).get("listJoin") or {}).get(lang) or {"sep": ", ", "last": " and "}
    if len(items) == 1:
        return items[0]
    return str(joins["sep"]).join(items[:-1]) + str(joins["last"]) + items[-1]


def text(k: str, lang: str, provider: dict[str, Any], flags: dict[str, bool], r: Rules) -> str:
    c = cfg(r)
    t = c.get("texts") or {}
    model = str(provider.get("model") or "").strip() or str((c.get("unknownModel") or {}).get(lang) or "a model")
    where = str(((c.get("where") or {}).get(str(provider.get("kind") or "HOST")) or {}).get(lang) or "")
    who = maker(model, r)
    values = {"model": model, "where": where, "maker": who or "", "features": features_text(flags, lang, r)}

    def line(key: str) -> str:
        s = str((t.get(key) or {}).get(lang) or (t.get(key) or {}).get("EN") or "")
        for name, v in values.items():
            s = s.replace("{" + name + "}", v)
        return s.strip()

    parts = [line("intro")]
    if k in ("MAKER", "MODEL", "WHO"):
        parts.append(line("runs"))
        parts.append(line("maker" if who else "makerUnknown"))
    if k in ("WHO", "CAPABILITIES"):
        parts.append(line("can"))
    if k in ("KHMER", "MEMORY", "ONLINE"):
        parts.append(line(k.lower()))
    return " ".join(p for p in parts if p)


def event(
    k: str,
    provider: dict[str, Any],
    flags: dict[str, bool],
    output_language: str,
    context: dict[str, Any],
    guard_events: list[dict[str, Any]],
    r: Rules,
) -> dict[str, Any]:
    """The `answer` event (like a tool-only answer): saved COMPLETE by the backend, no model call."""
    en = text(k, "EN", provider, flags, r)
    content, original, translations = en, None, {}
    if output_language == "KM":
        content, original = text(k, "KM", provider, flags, r), en
    elif output_language == "BOTH":
        translations = {"KM": text(k, "KM", provider, flags, r)}
    context["identityAnswer"] = k
    context["pipeline"] = "CHAT"
    return {
        "content": content,
        "originalContent": original,
        "translations": translations,
        "sources": [],
        "fromMessageId": None,
        "context": context,
        "guardEvents": guard_events,
    }
