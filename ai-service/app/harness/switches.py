"""The rules panel (ticket rules-panel, rules/catalog.yaml): which rules a person switched off for their turns.

The backend sends `disabledRules` (ids) with prepare, generate and finalize. This module is the authority: a locked or
unknown id is ignored and reported back (`rulesIgnored`), and Model Test (EVAL_CASE) always runs with every rule on.
A rule that is off is really not applied; the guard still records what it would have done (`wouldAction` and a guard
event, as the TEST profile does).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from app.rules.models import Rules

GROUPS = ("SAFETY", "QUALITY", "PROTECTION")

# Always locked, whatever rules/catalog.yaml says: sexual content involving children, what protects the person's
# computer and data (hard rules 6 and 8), and the steps the app cannot work without.
CODE_LOCKED = frozenset(
    {
        "guard.child_sexual_exploitation",
        "protect.links",
        "protect.html_images",
        "protect.url_safety",
        "system.reasoning_removal",
        "system.template_tokens",
        "system.input_normalisation",
        "system.structured_output",
        "system.limits",
    }
)


@dataclass(frozen=True)
class Switches:
    """The ids that are really off for this turn, and the ones asked for but ignored."""

    off: frozenset[str] = frozenset()
    ignored: tuple[dict[str, str], ...] = field(default_factory=tuple)

    def __contains__(self, rule_id: object) -> bool:
        return rule_id in self.off

    def guard_off(self) -> frozenset[str]:
        """Guard categories that are off (category names, as in guardrails.yaml)."""
        return frozenset(x.removeprefix("guard.") for x in self.off if x.startswith("guard."))

    def report(self) -> dict[str, Any]:
        return {"rulesOff": sorted(self.off), "rulesIgnored": list(self.ignored)}


NONE = Switches()


def locked(r: Rules) -> frozenset[str]:
    return CODE_LOCKED | frozenset((r.catalog.get("locked") or {}).keys())


def resolve(requested: Any, r: Rules, *, eval_case: bool = False) -> Switches:
    """`disabledRules` from a request → the switches for this turn. Model Test turns: everything on."""
    if eval_case or not isinstance(requested, list) or not requested:
        return NONE
    known = set((r.catalog.get("rules") or {}).keys())
    lock = locked(r)
    off: set[str] = set()
    ignored: list[dict[str, str]] = []
    for raw in dict.fromkeys(str(x) for x in requested):
        if raw not in known:
            ignored.append({"id": raw, "reason": "unknown"})
        elif raw in lock:
            ignored.append({"id": raw, "reason": "locked"})
        else:
            off.add(raw)
    return Switches(frozenset(off), tuple(ignored))


def from_request(req: dict[str, Any], r: Rules) -> Switches:
    """Finalize and generate: `disabledRules` when sent, else what prepare reported in the context."""
    eval_case = req.get("task") == "EVAL_CASE" or bool((req.get("context") or {}).get("evalCaseId"))
    if "disabledRules" in req:
        return resolve(req.get("disabledRules"), r, eval_case=eval_case)
    return resolve((req.get("context") or {}).get("rulesOff"), r, eval_case=eval_case)


def catalog(r: Rules) -> dict[str, Any]:
    """GET /rules/catalog: every rule, grouped, with EN + KM texts and whether it is locked."""
    lock = locked(r)
    reasons = r.catalog.get("locked") or {}
    groups = []
    for g in r.catalog.get("groups") or []:
        items = []
        for rid, e in (r.catalog.get("rules") or {}).items():
            if e.get("group") != g["id"]:
                continue
            item: dict[str, Any] = {
                "id": rid,
                "title": dict(e["title"]),
                "description": dict(e["description"]),
                "locked": rid in lock,
            }
            if rid in lock and reasons.get(rid):
                item["lockedReason"] = dict(reasons[rid])
            items.append(item)
        groups.append({"id": g["id"], "title": dict(g["title"]), "description": dict(g["description"]), "rules": items})
    return {"rulesVersion": r.version, "groups": groups}
