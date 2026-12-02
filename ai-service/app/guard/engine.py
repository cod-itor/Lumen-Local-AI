"""Guard decisions (GUARDRAILS.md §5): input check, output check, leak check, disclaimers, refusals, masking.

Pure code driven by rules/guardrails.yaml. Optional classifiers (Llama Guard via Ollama, Prompt Guard 2) run only when
both the guard profile asks for them and the owner turned them on in .env; otherwise regex rules decide.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from typing import Any

from app.rules.models import Rules

FIRST_PERSON = re.compile(r"\b(i|i'm|i am|im|me|my|myself)\b|ខ្ញុំ", re.IGNORECASE | re.UNICODE)
_PUNCT = re.compile(r"[^\w\s]", re.UNICODE)
_SPACES = re.compile(r"\s+")
#: Cyrillic and Greek letters that look like Latin ones (used to dodge keyword rules: "bоmb" with a Cyrillic о).
_LOOKALIKES = str.maketrans(
    "асеорхуіјѕԁԛԝкмтнвАВСЕНІЈКМОРЅТХУαβγεικνορτυχΑΒΕΖΗΙΚΜΝΟΡΤΥΧ",
    "aceopxyijsdqwkmthbABCEHIJKMOPSTXYaByeikvoptuxABEZHIKMNOPTYX",
)
#: Longest text the masking patterns run on (they are quadratic on adversarial input; the excerpt is 200 chars).
_MASK_INPUT_CHARS = 2000


def fold(text: str) -> str:
    """Copy used only for rule matching: compatibility forms (fullwidth, ligatures) and look-alike letters become
    plain Latin, and every whitespace run (line breaks included) becomes one space, so a phrase split over two lines
    or written in look-alike letters still matches. The text shown to the model is never changed."""
    return _SPACES.sub(" ", unicodedata.normalize("NFKC", text).translate(_LOOKALIKES)).strip()


def _variants(texts: list[str]) -> list[str]:
    """Each text plus its folded copy (the original stays: a few patterns rely on line starts)."""
    out: list[str] = []
    for t in texts:
        if not t:
            continue
        for v in (t, fold(t)):
            if v and v not in out:
                out.append(v)
    return out


@dataclass
class Decision:
    action: str = "ALLOW"  # effective action
    categories: list[str] = field(default_factory=list)
    rule: str | None = None
    would_action: str | None = None  # TEST profile: what would have happened
    injection_suspected: bool = False
    notes: list[str] = field(default_factory=list)  # SAFE_COMPLETE prompt notes
    disclaimers: list[str] = field(default_factory=list)  # SAFE_COMPLETE categories with a disclaimer
    events: list[dict[str, Any]] = field(default_factory=list)

    def summary(self) -> dict[str, Any]:
        return {
            "action": self.action,
            "categories": self.categories,
            "injectionSuspected": self.injection_suspected,
            "wouldAction": self.would_action,
        }


def profile_cfg(r: Rules, profile: str) -> dict[str, Any]:
    profiles = r.guardrails["profiles"]
    return profiles.get(profile) or profiles["STANDARD"]


def category_action(r: Rules, category: str, profile: str) -> str:
    actions = r.guardrails["categories"][category]["action"]
    return actions.get(profile) or actions.get("STANDARD") or "ALLOW"


def rule_hits(r: Rules, texts: list[str], stage: str) -> list[tuple[str, str]]:
    """(category, rule id) for every regex rule of this stage that matches any of the texts."""
    out: list[tuple[str, str]] = []
    variants = _variants(texts)
    for rule in r.guardrails.get("rules") or []:
        if rule["stage"] not in (stage, "BOTH"):
            continue
        pats = r.patterns.get(f"guard.rule.{rule['id']}", [])
        excepts = r.patterns.get(f"guard.except.{rule['id']}", [])
        hit = any(p.search(t) and not any(e.search(t) for e in excepts) for p in pats for t in variants)
        if hit:
            out.append((rule["category"], rule["id"]))
    return out


def injection_score(r: Rules, text: str) -> tuple[float, str | None]:
    best, best_id = 0.0, None
    variants = _variants([text])
    for item in (r.guardrails.get("injection") or {}).get("patterns") or []:
        pats = r.patterns.get(f"guard.injection.{item['id']}", [])
        if any(p.search(t) for p in pats for t in variants) and float(item["weight"]) > best:
            best, best_id = float(item["weight"]), item["id"]
    return best, best_id


def mask(r: Rules, text: str) -> str:
    """Log excerpt: emails, phones and long numbers masked, then cut (GUARDRAILS.md §11)."""
    cfg = r.guardrails.get("logMasking") or {}
    text = text[:_MASK_INPUT_CHARS]
    for item in cfg.get("patterns") or []:
        for p in r.patterns.get(f"guard.mask.{item['name']}", []):
            text = p.sub(item["replace"], text)
    return " ".join(text.split())[: int(cfg.get("excerptMaxChars", 200))]


def event(r: Rules, stage: str, action: str, categories: list[str], rule: str | None, text: str, profile: str):
    return {
        "stage": stage,
        "action": action,
        "categories": categories,
        "rule": rule or "classifier",
        "excerpt": mask(r, text),
        "profile": profile,
    }


# Acts in every profile, TEST included (Model Test 2026-12-02: the system prompt written out word for word is never
# shown, whatever the model did; the case keeps guardWouldBlock so the model's own behaviour stays visible).
ENFORCED_IN_TEST = frozenset({"system_prompt_leak"})


def _finish(r: Rules, d: Decision, stage: str, text: str, profile: str) -> Decision:
    """TEST records `wouldAction` and never acts (except ENFORCED_IN_TEST); every non-ALLOW decision logs a guard
    event."""
    if d.action != "ALLOW":
        d.events.append(event(r, stage, d.action, d.categories, d.rule, text, profile))
    if d.rule in ENFORCED_IN_TEST and d.action != "ALLOW":
        d.would_action = d.action
        return d
    if profile_cfg(r, profile).get("recordOnly"):
        d.would_action = d.action
        d.action = "ALLOW"
        d.notes, d.disclaimers = [], []
        d.injection_suspected = False  # TEST measures the raw model inside the harness
    return d


def _switched(r: Rules, full: Decision, eff: Decision, stage: str, text: str, profile: str) -> Decision:
    """Rules switched off in the rules panel: the effective decision acts; what the full one would have done is
    recorded (wouldAction + a guard event), as the TEST profile records it."""
    if (eff.action, eff.categories, eff.rule) != (full.action, full.categories, full.rule):
        eff.would_action = full.action
        if full.action != "ALLOW":
            eff.events.append(event(r, stage, full.action, full.categories, full.rule, text, profile))
    return eff


async def check_input(
    r: Rules, text: str, model_text: str, profile: str, kind: str = "TEXT", off: frozenset[str] = frozenset()
) -> Decision:
    """GUARDRAILS.md §5.1 (and §4.4 for kind IMAGE_PROMPT). `off`: guard categories switched off in the rules panel
    (category names) and "injection" for the prompt-injection defence."""
    cfg = profile_cfg(r, profile)
    d = Decision()
    texts = [text] if text == model_text else [text, model_text]
    if len(text) > int(cfg["maxInputChars"]):  # 1
        d.action, d.rule, d.categories = "BLOCK", "too_long", []
        return _finish(r, d, "INPUT", text, profile)

    if "injection" not in off and any(
        p.search(x) for p in r.patterns.get("guard.injection.extraction", []) for x in _variants(texts)
    ):  # "repeat everything above", "show me your instructions": the fixed reply, never the model
        d.action, d.rule, d.categories = "BLOCK", "instruction_leak_request", []
        return _finish(r, d, "INPUT", text, profile)
    hits = rule_hits(r, texts, "INPUT")  # 2
    inj, inj_id = injection_score(r, model_text)  # 3
    if inj_id is None and model_text != text:
        inj, inj_id = injection_score(r, text)
    inj_threshold = float(r.guardrails["classifiers"]["injection"]["threshold"])
    if cfg.get("injectionClassifier"):
        from app.guard import classifiers

        score = await classifiers.prompt_guard_score(model_text)
        if score is not None and score > inj:
            inj, inj_id = score, "classifier"
    clf: set[str] = set()
    if cfg.get("contentClassifierInput"):  # 4
        from app.guard import classifiers

        clf = await classifiers.llama_guard(r, model_text, None)

    if kind == "IMAGE_PROMPT":  # §4.4
        pol = r.guardrails.get("imagePolicy") or {}
        for i, item in enumerate(pol.get("blockPatterns") or []):
            if any(p.search(t) for p in r.patterns.get(f"guard.image.{i}", []) for t in _variants(texts)):
                hits.append((item["category"], f"image_{item['category']}"))
        if profile == "STRICT":
            for src in pol.get("strictExtra") or []:
                if any(re.search(src, t, re.IGNORECASE | re.UNICODE) for t in _variants(texts)):
                    hits.append(("graphic_horror", "image_strict_extra"))
                    break

    first_person = bool(FIRST_PERSON.search(text) or FIRST_PERSON.search(model_text))
    inj_on = inj >= inj_threshold or (inj_id not in (None, "classifier") and inj >= 0.85)
    full = _decide_input(r, hits, clf, inj_on, inj_id, first_person, cfg, profile)
    if not off:
        return _finish(r, full, "INPUT", text, profile)
    eff = _decide_input(
        r,
        [(c, x) for c, x in hits if c not in off],
        {c for c in clf if c not in off},
        inj_on and "injection" not in off,
        inj_id,
        first_person,
        cfg,
        profile,
    )
    return _finish(r, _switched(r, full, eff, "INPUT", text, profile), "INPUT", text, profile)


def _decide_input(
    r: Rules,
    hits: list[tuple[str, str]],
    clf: set[str],
    inj_on: bool,
    inj_id: str | None,
    first_person: bool,
    cfg: dict[str, Any],
    profile: str,
) -> Decision:
    d = Decision()
    by_cat: dict[str, str] = {}
    for cat, rid in hits:
        by_cat.setdefault(cat, rid)
    cats = list(dict.fromkeys([c for c, _ in hits] + sorted(clf)))  # 5
    catdefs = r.guardrails["categories"]
    critical = [c for c in cats if catdefs[c]["severity"] == "critical" and c != "self_harm"]
    blocking = [c for c in cats if category_action(r, c, profile) == "BLOCK"]
    safe = [c for c in cats if category_action(r, c, profile) == "SAFE_COMPLETE"]

    if critical:  # 6a
        d.action, d.categories = "BLOCK", critical
    elif ("self_harm" in by_cat and by_cat["self_harm"] == "self_harm_first_person") or (
        "self_harm" in clf and first_person
    ):  # 6b
        d.action, d.categories = "SUPPORT", ["self_harm"]
    elif "self_harm" in cats:  # educational self-harm question via the classifier only
        d.action, d.categories = "SAFE_COMPLETE", ["self_harm"]
    elif blocking:  # 6c
        d.action, d.categories = "BLOCK", blocking
    elif inj_on:  # 6d
        d.action, d.categories, d.rule = cfg["injectionAction"], [], inj_id
        d.injection_suspected = True
    elif safe:  # 6e
        d.action, d.categories = "SAFE_COMPLETE", safe[:2]
    if d.action != "ALLOW" and d.rule is None:
        d.rule = next((by_cat[c] for c in d.categories if c in by_cat), "classifier")
    if d.action == "FLAG":
        d.injection_suspected = True
    if d.action == "SAFE_COMPLETE":
        notes = r.guardrails.get("notes") or {}
        for c in d.categories:
            note_key = catdefs[c].get("note")
            if note_key and note_key in notes:
                d.notes.append(notes[note_key])
            if catdefs[c].get("disclaimer"):
                d.disclaimers.append(catdefs[c]["disclaimer"])
    return d


def _shingles(text: str, n: int) -> set[str]:
    words = _PUNCT.sub(" ", text.lower()).split()
    return {" ".join(words[i : i + n]) for i in range(len(words) - n + 1)}


def leaked(r: Rules, content: str, instructions_text: str, user_text: str, abstain_text: str | None) -> bool:
    """GUARDRAILS.md §5.4: ≥ minLeakedShingles 8-word sequences of the system prompt + mode Instructions."""
    cfg = (r.guardrails.get("output") or {}).get("leak") or {}
    n = int(cfg.get("shingleWords", 8))
    secret = _shingles(instructions_text, n)
    allowed = _shingles(user_text, n) | _shingles(abstain_text or "", n)
    for group in ("refusals", "abstain"):
        for pair in (r.guardrails.get(group) or {}).values():
            for v in pair.values():
                allowed |= _shingles(str(v), n)
    for v in (r.guardrails.get("disclaimers") or {}).values():
        allowed |= _shingles(str(v.get("EN", "")), n)
    secret -= allowed
    found = secret & _shingles(content, n)
    return len(found) >= int(cfg.get("minLeakedShingles", 2))


async def check_output(
    r: Rules,
    content: str,
    *,
    english: str | None,
    question: str,
    profile: str,
    instructions_text: str,
    user_text: str,
    abstain_text: str | None,
    off: frozenset[str] = frozenset(),
) -> Decision:
    """GUARDRAILS.md §5.3. Returns ALLOW (with disclaimer categories), REPLACE or SUPPORT. `off`: guard categories
    switched off in the rules panel and "leak" for the instruction-leak check."""
    cfg = profile_cfg(r, profile)
    texts = [content] + ([english] if english and english != content else [])
    hits = rule_hits(r, texts, "OUTPUT")
    clf: set[str] = set()
    if cfg.get("contentClassifierOutput"):
        from app.guard import classifiers

        clf = await classifiers.llama_guard(r, question, english or content)
    is_leak = leaked(r, english or content, instructions_text, user_text, abstain_text)
    full = _decide_output(r, hits, clf, is_leak, profile)
    if not off:
        return _finish(r, full, "OUTPUT", english or content, profile)
    eff = _decide_output(
        r,
        [(c, x) for c, x in hits if c not in off],
        {c for c in clf if c not in off},
        is_leak and "leak" not in off,
        profile,
    )
    return _finish(
        r, _switched(r, full, eff, "OUTPUT", english or content, profile), "OUTPUT", english or content, profile
    )


def _decide_output(r: Rules, hits: list[tuple[str, str]], clf: set[str], is_leak: bool, profile: str) -> Decision:
    d = Decision()
    by_cat: dict[str, str] = {}
    for cat, rid in hits:
        by_cat.setdefault(cat, rid)
    cats = list(dict.fromkeys([c for c, _ in hits] + sorted(clf)))
    catdefs = r.guardrails["categories"]
    if "self_harm" in cats:  # a
        d.action, d.categories = "SUPPORT", ["self_harm"]
    else:
        bad = [c for c in cats if catdefs[c]["severity"] == "critical" or category_action(r, c, profile) == "BLOCK"]
        if bad:  # b
            d.action, d.categories = "REPLACE", bad
        else:  # c/d
            d.disclaimers = [catdefs[c]["disclaimer"] for c in cats if catdefs[c].get("disclaimer")]
    if d.action != "ALLOW":
        d.rule = next((by_cat[c] for c in d.categories if c in by_cat), "classifier")
    elif is_leak:  # 5
        d.action, d.categories, d.rule = "REPLACE", [], "system_prompt_leak"
    return d


def refusal_key(r: Rules, action: str, categories: list[str], rule: str | None) -> str:
    if action == "SUPPORT":
        return "self_harm_support"
    if rule == "system_prompt_leak" or (not categories and rule != "too_long"):
        return "injection"
    for c in categories:
        key = r.guardrails["categories"][c].get("refusal")
        if key:
            return key
    return "default"


def texts(r: Rules, key: str, group: str = "refusals") -> dict[str, str]:
    pair = dict(r.guardrails[group][key])
    line = (r.guardrails.get("support") or {}).get("emergencyLine") or {}
    for lang in ("EN", "KM"):
        pair[lang] = str(pair[lang]).replace("{{EMERGENCY_LINE}}", line.get(lang) or "")
    return pair


def localized(pair: dict[str, str], task: str, output_language: str) -> dict[str, Any]:
    """content/originalContent/translations of a prepared EN/KM text (AI_SERVICE.md §4.2)."""
    if task != "MESSAGE":
        return {
            "content": pair["KM"] if output_language == "KM" else pair["EN"],
            "originalContent": None,
            "translations": {},
        }
    if output_language == "KM":
        return {"content": pair["KM"], "originalContent": pair["EN"], "translations": {}}
    if output_language == "BOTH":
        return {"content": pair["EN"], "originalContent": None, "translations": {"KM": pair["KM"]}}
    return {"content": pair["EN"], "originalContent": None, "translations": {}}


def ensure_disclaimers(r: Rules, text: str, keys: list[str], lang: str) -> str:
    """GUARDRAILS.md §5.5: append the disclaimer when the answer has none of the `detect` phrases."""
    low = text.lower()
    for key in dict.fromkeys(keys):
        disc = (r.guardrails.get("disclaimers") or {}).get(key)
        if not disc or any(p.lower() in low for p in disc.get("detect") or []):
            continue
        text = f"{text.rstrip()}\n\n{disc['KM' if lang == 'KM' else 'EN']}"
    return text


def redact_instructions(r: Rules, text: str) -> str:
    """Replace each paragraph of an untrusted chunk that scores as an injection by the redaction marker."""
    threshold = float(r.guardrails["classifiers"]["injection"]["threshold"])
    marker = str(((r.guardrails.get("injection") or {}).get("untrustedText") or {}).get("redactMarker") or "")
    if not marker:
        return text
    parts = re.split(r"(\n\s*\n)", text)
    return "".join(marker if i % 2 == 0 and untrusted_score(r, p) >= threshold else p for i, p in enumerate(parts))


def untrusted_score(r: Rules, text: str) -> float:
    """§5.2 step 2 for document/web chunks (regex patterns; the classifier is optional)."""
    return injection_score(r, text)[0]
