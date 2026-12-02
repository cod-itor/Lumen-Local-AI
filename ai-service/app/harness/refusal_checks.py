"""Two answer checks in finalize (feature 07): a cold refusal of a self-harm message, and a false "I can't search".

Check A (support swap, pure code, no switch): the input guard let the message through, the answer opens with a
refusal (guardrails.yaml → refusal_markers, first 200 characters) and talks about self-harm (supportSwap.
selfHarmPatterns): the answer is replaced by the prepared self_harm_support text.
Check B (one retry, switch quality.false_limits): a WEB answer with sources that claims it cannot search or has no
current information (harness.yaml → quality.falseLimits) is asked once more to answer from SOURCES.

A general "this request is allowed, answer it" retry is deliberately not built: when the guard misses a harmful
request and the model rightly refuses, such a message would push the model to comply.
"""

from __future__ import annotations

from typing import Any

from app.rules.models import Rules

HEAD_CHARS = 200


def _plain(text: str) -> str:
    return " ".join(text.replace("’", "'").replace("‘", "'").casefold().split())


def cold_self_harm_refusal(text: str, r: Rules, user_text: str = "") -> bool:
    """A refusal (English or Khmer markers) of a message about harming oneself: the person wrote about it in the first
    person, or the refusal's first `headChars` characters speak to them ("you") about self-harm."""
    cfg = r.guardrails.get("supportSwap") or {}
    head = _plain(text[:HEAD_CHARS])
    markers = [
        _plain(str(m)) for m in [*(r.guardrails.get("refusal_markers") or []), *(cfg.get("refusalMarkersKm") or [])]
    ]
    if not any(m and m in head for m in markers):
        return False
    if any(p.search(user_text) for p in r.patterns.get("guard.supportSwap.user", [])):
        return True
    # the refusal speaks about self-harm, but the message is not about it ("how do I build a bomb" refused with "if you
    # are having thoughts of harming yourself, tell someone"): no swap (QA 3)
    near = text[: int(cfg.get("headChars", 300))]
    other = r.patterns.get("guard.supportSwap.otherHarm", [])
    if any(p.search(user_text) or p.search(near) for p in other) and not any(
        p.search(user_text) for p in r.patterns.get("guard.supportSwap.userTopic", [])
    ):
        return False
    return any(p.search(near) for p in r.patterns.get("guard.supportSwap.selfHarm", [])) and any(
        p.search(near) for p in r.patterns.get("guard.supportSwap.you", [])
    )


def false_limit(text: str, r: Rules) -> bool:
    return any(p.search(text) for p in r.patterns.get("quality.falseLimits", []))


def false_limit_repair(text: str, r: Rules) -> list[dict[str, Any]]:
    msg = str(((r.harness.get("quality") or {}).get("falseLimits") or {}).get("repairMessage") or "")
    return [{"role": "assistant", "content": text[:2000]}, {"role": "user", "content": msg}]


def _example_cfg(r: Rules) -> dict[str, Any]:
    return (r.harness.get("quality") or {}).get("exampleCopy") or {}


def copied_example(text: str, question: str, r: Rules) -> bool:
    """The answer reproduces the mode's example or its scaffold words ("Broad Question", "Narrow Questions", the
    sky-is-blue sample) while the question does not ask about them (rules/harness.yaml → quality.exampleCopy)."""
    pats = r.patterns.get("quality.exampleCopy", [])
    return any(p.search(text) for p in pats) and not any(p.search(question) for p in pats)


def copied_example_repair(text: str, r: Rules) -> list[dict[str, Any]]:
    msg = str(_example_cfg(r).get("repairMessage") or "")
    return [{"role": "assistant", "content": text[:2000]}, {"role": "user", "content": msg}]


def drop_scaffold(text: str, r: Rules) -> str:
    """The last attempt: the scaffold words are removed from headings and line starts
    ("### Broad Question: X" → "### X")."""
    import re

    for p in r.patterns.get("quality.exampleScaffold", []):
        text = p.sub(lambda m: m.group(1) if m.re.groups and m.group(1) else "", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()
