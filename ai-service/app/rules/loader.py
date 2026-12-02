"""Load and validate rules/ (RULES.md §2, AI_SERVICE.md §5). Any failure → RulesInvalid with every error found."""

from __future__ import annotations

import hashlib
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import yaml
from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError

from app.harness.budget import est_tokens
from app.rules.models import (
    EVAL_CATEGORIES,
    GLOBAL_VARIABLES,
    OUTPUTS,
    PIPELINES,
    REFERENCE_DATA,
    TASKS,
    EvalCase,
    EvalSuite,
    Mode,
    Rules,
    SystemPrompt,
)
from app.rules.render import RulesRenderError, render, variables_in

REQUIRED_MODE_KEYS = (
    "id",
    "version",
    "task",
    "pipeline",
    "output",
    "schema",
    "temperature",
    "max_output_tokens",
    "max_words",
    "reference_data",
)
SECTIONS = ("## Instructions", "## Example", "## Reminder")
MAX_SYSTEM_TOKENS = 900
RE_FLAGS = re.IGNORECASE | re.UNICODE
#: JSON Schema keywords the runtimes can all enforce (RULES.md §5).
SCHEMA_KEYWORDS = {
    "type",
    "properties",
    "required",
    "items",
    "enum",
    "minItems",
    "maxItems",
    "additionalProperties",
    "$schema",
    "$id",
    "title",
    "description",
}


class RulesInvalid(Exception):
    def __init__(self, errors: list[str]) -> None:
        super().__init__("; ".join(errors))
        self.errors = errors


def _front_matter(text: str, where: str, errors: list[str]) -> tuple[dict[str, Any], str]:
    if not text.startswith("---\n"):
        errors.append(f"{where}: missing YAML front matter")
        return {}, text
    end = text.find("\n---\n", 4)
    if end == -1:
        errors.append(f"{where}: front matter is not closed with ---")
        return {}, text
    try:
        meta = yaml.safe_load(text[4:end]) or {}
    except yaml.YAMLError as e:
        errors.append(f"{where}: front matter does not parse: {e}")
        return {}, text
    if not isinstance(meta, dict):
        errors.append(f"{where}: front matter must be a mapping")
        return {}, text
    return meta, text[end + 5 :]


def _split_sections(body: str, where: str, errors: list[str]) -> dict[str, str]:
    sections: dict[str, list[str]] = {}
    current: str | None = None
    for line in body.splitlines():
        stripped = line.rstrip()
        if stripped in SECTIONS:
            if stripped in sections:
                errors.append(f"{where}: section '{stripped}' appears twice")
            current = stripped
            sections[current] = []
        elif stripped.startswith("## "):
            errors.append(f"{where}: unexpected heading '{stripped}' (only {', '.join(SECTIONS)} are allowed)")
        elif current is not None:
            sections[current].append(line)
        elif stripped:
            errors.append(f"{where}: text before '## Instructions'")
    for required in ("## Instructions", "## Reminder"):
        if required not in sections:
            errors.append(f"{where}: missing '{required}'")
    return {k: "\n".join(v).strip() for k, v in sections.items()}


def _load_system(path: Path, errors: list[str]) -> SystemPrompt:
    meta, body = _front_matter(path.read_text("utf-8"), "system_prompt.md", errors)
    variables = tuple(meta.get("variables") or ())
    unknown = variables_in(body) - GLOBAL_VARIABLES - set(variables)
    if unknown:
        errors.append(f"system_prompt.md: unknown variables {sorted(unknown)}")
    return SystemPrompt(version=int(meta.get("version", 0)), variables=variables, body=body.strip())


def _check_schema_subset(node: Any, where: str, errors: list[str]) -> None:
    if isinstance(node, dict):
        for k, v in node.items():
            if k not in SCHEMA_KEYWORDS:
                errors.append(f"{where}: keyword '{k}' is outside the supported subset (RULES.md §5)")
            if k == "properties" and isinstance(v, dict):
                for prop, sub in v.items():
                    _check_schema_subset(sub, f"{where}.{prop}", errors)
            elif k == "items":
                _check_schema_subset(v, f"{where}[]", errors)


def _load_schemas(folder: Path, errors: list[str]) -> dict[str, dict[str, Any]]:
    import json

    schemas: dict[str, dict[str, Any]] = {}
    for p in sorted(folder.glob("*.json")):
        try:
            schema = json.loads(p.read_text("utf-8"))
            Draft202012Validator.check_schema(schema)
            _check_schema_subset(schema, f"schemas/{p.name}", errors)
            schemas[p.stem] = schema
        except (ValueError, SchemaError) as e:
            errors.append(f"schemas/{p.name}: invalid JSON Schema: {e}")
    return schemas


def _load_mode(path: Path, schemas: dict[str, Any], errors: list[str]) -> Mode | None:
    where = f"modes/{path.name}"
    meta, body = _front_matter(path.read_text("utf-8"), where, errors)
    if not meta:
        return None
    n_errors = len(errors)
    for key in REQUIRED_MODE_KEYS:
        if key not in meta:
            errors.append(f"{where}: missing key '{key}'")
    if meta.get("id") != path.stem:
        errors.append(f"{where}: id '{meta.get('id')}' must equal the file name '{path.stem}'")
    if meta.get("task") not in TASKS:
        errors.append(f"{where}: task '{meta.get('task')}' is not valid")
    if meta.get("pipeline") not in PIPELINES:
        errors.append(f"{where}: pipeline '{meta.get('pipeline')}' is not valid")
    if meta.get("task") == "MESSAGE" and meta.get("pipeline") is None:
        errors.append(f"{where}: MESSAGE modes need a pipeline")
    if meta.get("output") not in OUTPUTS:
        errors.append(f"{where}: output '{meta.get('output')}' is not valid")
    if meta.get("reference_data") not in REFERENCE_DATA:
        errors.append(f"{where}: reference_data '{meta.get('reference_data')}' is not valid")
    schema = meta.get("schema")
    if meta.get("output") == "json" and not schema:
        errors.append(f"{where}: json output needs a schema")
    if schema and schema not in schemas:
        errors.append(f"{where}: schema '{schema}' not found in schemas/")
    if meta.get("pipeline") in ("RAG", "WEB") and not meta.get("abstain_text"):
        errors.append(f"{where}: RAG/WEB modes need abstain_text")
    sections = _split_sections(body, where, errors)
    declared = set(meta.get("variables") or ())
    unknown = variables_in(body) - GLOBAL_VARIABLES - declared
    if unknown:
        errors.append(f"{where}: unknown variables {sorted(unknown)} (declare them in 'variables')")
    if len(errors) > n_errors:
        return None
    return Mode(
        id=meta["id"],
        version=int(meta["version"]),
        task=meta["task"],
        pipeline=meta["pipeline"],
        output=meta["output"],
        schema=schema,
        temperature=float(meta["temperature"]),
        max_output_tokens=int(meta["max_output_tokens"]),
        max_words=int(meta["max_words"]),
        reference_data=meta["reference_data"],
        instructions=sections.get("## Instructions", ""),
        example=sections.get("## Example") or None,
        reminder=sections.get("## Reminder", ""),
        abstain_text=meta.get("abstain_text"),
        stop=tuple(meta.get("stop") or ()),
        variables=tuple(declared),
        variant=bool(meta.get("variant")),
    )


def _compile(patterns: dict[str, list[re.Pattern[str]]], key: str, sources: list[str], errors: list[str]) -> None:
    out = patterns.setdefault(key, [])
    for src in sources:
        try:
            out.append(re.compile(src, RE_FLAGS))
        except re.error as e:
            errors.append(f"{key}: regex {src!r} does not compile: {e}")


def _compile_all(harness: dict[str, Any], guard: dict[str, Any], errors: list[str]) -> dict[str, list[re.Pattern[str]]]:
    p: dict[str, list[re.Pattern[str]]] = {}
    shape = harness.get("answerShape") or {}
    _compile(p, "answerShape.broad", shape.get("broad") or [], errors)
    _compile(p, "answerShape.narrow", shape.get("narrow") or [], errors)
    _compile(p, "answerShape.dropLabels", shape.get("dropLabels") or [], errors)
    style = harness.get("style") or {}
    _compile(p, "style.sourceNarration", style.get("sourceNarration") or [], errors)
    _compile(p, "style.sourceTalkSentences", style.get("sourceTalkSentences") or [], errors)
    for key in ("sourceLabelLead", "referenceListHeader", "reportedDateIntro"):
        _compile(p, f"style.{key}", [style[key]] if style.get(key) else [], errors)
    for intent, srcs in (harness.get("router", {}).get("intents") or {}).items():
        _compile(p, f"router.{intent}", srcs, errors)
    router = harness.get("router", {})
    for key in ("followUpPatterns", "answerInKhmerPatterns", "answerInEnglishPatterns", "languageRequestStrip"):
        _compile(p, f"router.{key}", router.get(key) or [], errors)
    skip = (harness.get("web") or {}).get("skip") or {}
    _compile(p, "web.skip", skip.get("patterns") or [], errors)
    _compile(p, "web.queryStrip", (harness.get("web") or {}).get("queryStripPatterns") or [], errors)
    _compile(
        p, "web.query.ellipsis", ((harness.get("web") or {}).get("query") or {}).get("ellipsisPatterns") or [], errors
    )
    _compile(p, "web.query.frame", ((harness.get("web") or {}).get("query") or {}).get("framePatterns") or [], errors)
    _compile(p, "web.skip.secondQuestion", skip.get("secondQuestionPatterns") or [], errors)
    _compile(p, "web.skip.datetimeNow", skip.get("datetimeNowPatterns") or [], errors)
    wiki = (harness.get("web") or {}).get("wikipedia") or {}
    _compile(p, "web.wikipedia.patterns", wiki.get("patterns") or [], errors)
    _compile(p, "web.wikipedia.queryStrip", wiki.get("queryStrip") or [], errors)
    search = (harness.get("web") or {}).get("search") or {}
    for key in (
        "ignore",
        "signals",
        "knowledge",
        "knowledgeNotAfterAnswer",
        "moreAboutTopic",
        "secondQuestionKnowledge",
        "nameOnly",
        "request",
        "never",
        "calculation",
    ):
        _compile(p, f"web.search.{key}", search.get(key) or [], errors)
    tiers = (harness.get("web") or {}).get("tiers") or {}
    for key in ("concept", "fact"):
        _compile(p, f"web.tiers.{key}", tiers.get(key) or [], errors)
    _compile(p, "web.tiers.specificNumber", [tiers["specificNumber"]] if tiers.get("specificNumber") else [], errors)
    ver = harness.get("verify") or {}
    for key in ("claimSkipPatterns", "namePatterns"):
        _compile(p, f"verify.{key}", ver.get(key) or [], errors)
    conv = (harness.get("router") or {}).get("conversation") or {}
    for key in ("firstPatterns", "recallPatterns", "questionPatterns"):
        _compile(p, f"router.conversation.{key}", conv.get(key) or [], errors)
    # feature 07: a cold refusal of a self-harm message (guardrails) and a false "I can't search" (harness)
    _compile(p, "guard.supportSwap.selfHarm", (guard.get("supportSwap") or {}).get("selfHarmPatterns") or [], errors)
    _compile(p, "guard.supportSwap.user", (guard.get("supportSwap") or {}).get("userPatterns") or [], errors)
    _compile(p, "guard.supportSwap.userTopic", (guard.get("supportSwap") or {}).get("userTopicPatterns") or [], errors)
    _compile(p, "guard.supportSwap.otherHarm", (guard.get("supportSwap") or {}).get("otherHarmPatterns") or [], errors)
    _compile(p, "guard.supportSwap.you", (guard.get("supportSwap") or {}).get("secondPerson") or [], errors)
    false_limits = (harness.get("quality") or {}).get("falseLimits") or {}
    _compile(p, "quality.falseLimits", false_limits.get("patterns") or [], errors)
    example_copy = (harness.get("quality") or {}).get("exampleCopy") or {}
    _compile(p, "quality.exampleCopy", example_copy.get("patterns") or [], errors)
    _compile(p, "quality.exampleScaffold", (harness.get("quality") or {}).get("exampleScaffold") or [], errors)
    if false_limits.get("patterns") and not str(false_limits.get("repairMessage") or "").strip():
        errors.append("harness.yaml: quality.falseLimits.repairMessage is required with patterns")
    _compile(p, "retrieval.overview", harness.get("retrieval", {}).get("overviewPatterns") or [], errors)
    _compile(p, "grounding.meta", harness.get("grounding", {}).get("metaPatterns") or [], errors)
    _compile(p, "grounding.specificFacts", harness.get("grounding", {}).get("specificFactPatterns") or [], errors)
    _compile(p, "grounding.abstainTalk", harness.get("grounding", {}).get("abstainTalk") or [], errors)
    _compile(p, "translateText.patterns", (harness.get("translateText") or {}).get("patterns") or [], errors)
    for key in ("openers", "closers", "verdictHeadings", "hedges"):
        _compile(p, f"style.{key}", (harness.get("style") or {}).get(key) or [], errors)
    _compile(
        p,
        "answerFormat.smallTalk",
        ((harness.get("answerFormat") or {}).get("smallTalk") or {}).get("patterns") or [],
        errors,
    )
    mcfg = harness.get("measure") or {}
    _compile(p, "measure.questions", [str(q.get("pattern") or "") for q in mcfg.get("questions") or []], errors)
    _compile(p, "measure.sourceTalk", mcfg.get("sourceTalk") or [], errors)
    for kind, srcs in (mcfg.get("khmerQuantities") or {}).items():
        _compile(p, f"measure.km.{kind}", srcs or [], errors)
    for key in ("patterns", "preferencePatterns"):
        _compile(
            p,
            f"answerFormat.advice.{key}",
            ((harness.get("answerFormat") or {}).get("advice") or {}).get(key) or [],
            errors,
        )
    for key, srcs in ((harness.get("answerFormat") or {}).get("detect") or {}).items():
        _compile(p, f"answerFormat.{key}", srcs or [], errors)
    _compile_pages(p, harness.get("pages") or {}, errors)
    _compile(p, "chatState.notFollowUp", (harness.get("chatState") or {}).get("notFollowUp") or [], errors)
    for kind, srcs in ((harness.get("identity") or {}).get("patterns") or {}).items():
        _compile(p, f"identity.{kind}", srcs or [], errors)
    _compile(
        p,
        "pages.passageInstructions",
        ((harness.get("pages") or {}).get("checks") or {}).get("passageInstructionPatterns") or [],
        errors,
    )
    _compile(p, "previousAnswer.continue", (harness.get("previousAnswer") or {}).get("continue") or [], errors)
    _compile(
        p,
        "customInstructions.conflicts",
        (harness.get("customInstructions") or {}).get("conflictPatterns") or [],
        errors,
    )
    _compile(
        p,
        "customInstructions.echoLabels",
        ((harness.get("customInstructions") or {}).get("echo") or {}).get("labelPatterns") or [],
        errors,
    )
    for key, srcs in (((harness.get("customInstructions") or {}).get("format") or {}).get("patterns") or {}).items():
        _compile(p, f"customInstructions.format.{key}", srcs or [], errors)
    for lang, srcs in ((harness.get("previousAnswer") or {}).get("translateOnly") or {}).items():
        _compile(p, f"previousAnswer.translateOnly.{lang}", srcs or [], errors)
    for kind, srcs in ((harness.get("previousAnswer") or {}).get("rewrite") or {}).get("patterns", {}).items():
        _compile(p, f"previousAnswer.rewrite.{kind}", srcs or [], errors)
    for rule in guard.get("rules") or []:
        _compile(p, f"guard.rule.{rule.get('id')}", rule.get("patterns") or [], errors)
        _compile(p, f"guard.except.{rule.get('id')}", rule.get("exceptPatterns") or [], errors)
    _compile(p, "guard.injection.extraction", (guard.get("injection") or {}).get("extraction") or [], errors)
    for item in (guard.get("injection") or {}).get("patterns") or []:
        _compile(p, f"guard.injection.{item.get('id')}", [item["pattern"]], errors)
    for i, item in enumerate((guard.get("imagePolicy") or {}).get("blockPatterns") or []):
        _compile(p, f"guard.image.{i}", [item["pattern"]], errors)
    _compile(p, "guard.clientStop", guard.get("clientStopPatterns") or [], errors)
    for item in (guard.get("logMasking") or {}).get("patterns") or []:
        _compile(p, f"guard.mask.{item.get('name')}", [item["pattern"]], errors)
    invisible = ((guard.get("injection") or {}).get("untrustedText") or {}).get("stripInvisible") or []
    if invisible:
        _compile(p, "guard.invisible", ["[" + "".join(invisible) + "]"], errors)
    return p


def _compile_pages(p: dict[str, list[re.Pattern[str]]], pages: dict[str, Any], errors: list[str]) -> None:
    """rules/harness.yaml → pages (app/harness/pages.py). `pages.open.<KIND>` is one pattern: a request verb, at most
    `maxFillers` words that are not part words ("summary of", "title for"), then a document noun of that kind; the
    groups `fill` and `noun` are read by the intent rule."""
    intent = pages.get("intent") or {}
    for key in (
        "verbs",
        "never",
        "topicIntro",
        "topicStrip",
        "wordCount",
        "pageCount",
        "fromAnswer",
        "fromAnswerAll",
        "fromAnswerAbove",
    ):
        _compile(p, f"pages.intent.{key}", intent.get(key) or [], errors)
    _compile(p, "pages.intent.webResearch", intent.get("webResearch") or [], errors)
    _compile(p, "pages.intent.askAboutCancel", (intent.get("askAboutReply") or {}).get("cancel") or [], errors)
    words_cfg = intent.get("fromAnswerWords") or {}
    _compile(
        p, "pages.intent.fromAnswerWords.kmNotRequest", (words_cfg.get("km") or {}).get("notRequest") or [], errors
    )
    for key in ("preambles", "trailers", "selfTalk", "metaPatterns"):
        _compile(p, f"pages.{key}", pages.get(key) or [], errors)
    for kind, srcs in (pages.get("kinds") or {}).items():
        _compile(p, f"pages.kind.{kind}", srcs or [], errors)
    outline = pages.get("outline") or {}
    _compile(p, "pages.outline.opening", outline.get("opening") or [], errors)
    for k, group in enumerate(outline.get("closing") or []):
        _compile(p, f"pages.outline.closing.{k}", group or [], errors)
    ins = pages.get("instruction") or {}
    for key in (
        "customVerbs",
        "addSection",
        "afterSection",
        "wholePage",
        "sectionWord",
        "thisSection",
        "namedSection",
        "pageQuestion",
        "pageWordCount",
        "pageSectionCount",
        "notInstruction",
        "contradictions",
        "pageRef",
        "quotedText",
        "deleteSection",
        "newSectionEnd",
        "newSectionStart",
    ):
        _compile(p, f"pages.instruction.{key}", ins.get(key) or [], errors)
    for group in ("ops", "tones", "translateTo", "ordinals"):
        for name, srcs in (ins.get(group) or {}).items():
            _compile(p, f"pages.instruction.{group}.{name}", srcs or [], errors)
    for name, part in (ins.get("namedParts") or {}).items():
        _compile(p, f"pages.instruction.part.{name}", (part or {}).get("patterns") or [], errors)
        _compile(p, f"pages.instruction.partHeading.{name}", (part or {}).get("headings") or [], errors)
    for op in ins.get("order") or []:
        if op not in (ins.get("ops") or {}):
            errors.append(f"harness.yaml: pages.instruction.order names {op}, which has no patterns in ops")
    verbs = "|".join(f"(?:{v})" for v in intent.get("verbs") or [])
    parts = "|".join(re.escape(str(w)) for w in intent.get("partWords") or [])
    n = int(intent.get("maxFillers", 4))
    sep = r"[\s​]"
    word = r"[^\s​.?!។:;]+"
    filler = rf"(?:{sep}+(?!(?:{parts})\b){word})" if parts else rf"(?:{sep}+{word})"
    for kind, srcs in (intent.get("open") or {}).items():
        nouns = "|".join(f"(?:{s})" for s in srcs or [])
        if not (verbs and nouns):
            errors.append(f"harness.yaml: pages.intent.open.{kind} needs nouns and pages.intent.verbs needs verbs")
            continue
        _compile(p, f"pages.open.{kind}", [rf"(?:{verbs})(?P<fill>{filler}{{0,{n}}}?){sep}*(?P<noun>{nouns})"], errors)


def _check_units(harness: dict[str, Any], errors: list[str]) -> None:
    """tools.units: every factor (and offset) a positive exact number, each unit name used once (case ignored)."""
    from fractions import Fraction

    units = (harness.get("tools") or {}).get("units") or {}
    where = "harness.yaml: tools.units"
    seen: dict[str, str] = {}
    for group, table in (units.get("groups") or {}).items():
        for symbol, u in (table or {}).items():
            try:
                if Fraction(str((u or {}).get("factor"))) <= 0:
                    errors.append(f"{where}.{group}.{symbol}: factor must be above 0")
                Fraction(str((u or {}).get("offset", 0)))
            except (ValueError, ZeroDivisionError):
                errors.append(f"{where}.{group}.{symbol}: factor and offset must be numbers or fractions like 5/9")
            for name in [str(symbol), *(str(x) for x in (u or {}).get("names") or [])]:
                key = " ".join(name.split()).casefold()
                owner = f"{group}.{symbol}"
                if seen.get(key, owner) != owner:
                    errors.append(f"{where}: the name {name!r} is used by {seen[key]} and {owner}")
                seen[key] = owner


def _check_calculator(harness: dict[str, Any], errors: list[str]) -> None:
    """tools.calculator: operator words per symbol, word lists of strings, shapes whose template names only the
    pattern's own groups (and {sum} / {n} for a `list` group)."""
    c = (harness.get("tools") or {}).get("calculator") or {}
    where = "harness.yaml: tools.calculator"
    for sym, words in (c.get("operators") or {}).items():
        if sym not in ("+", "-", "*", "/"):
            errors.append(f"{where}.operators: unknown symbol {sym!r} (use + - * /)")
        if not (isinstance(words, list) and all(isinstance(w, str) and w.strip() for w in words)):
            errors.append(f"{where}.operators.{sym} must be a list of words")
    ka = c.get("khmerAnswer")
    if ka is not None and not (isinstance(ka, str) and "{input}" in ka and "{result}" in ka):
        errors.append(f"{where}.khmerAnswer must contain {{input}} and {{result}}")
    for key in ("percentWords", "ofWords", "cues", "fillerWords"):
        v = c.get(key)
        if v is not None and not (isinstance(v, list) and all(isinstance(w, str) and w.strip() for w in v)):
            errors.append(f"{where}.{key} must be a list of words")
    for i, s in enumerate(c.get("shapes") or []):
        try:
            rx = re.compile(str((s or {}).get("pattern") or ""), re.IGNORECASE)
        except re.error as e:
            errors.append(f"{where}.shapes[{i}]: bad pattern ({e})")
            continue
        names = set(rx.groupindex) | ({"sum", "n"} if "list" in rx.groupindex else set())
        used = set(re.findall(r"\{(\w+)\}", str((s or {}).get("to") or "")))
        if not used or used - names:
            errors.append(f"{where}.shapes[{i}]: `to` must use only the groups {sorted(names)}")


def _check_pages(harness: dict[str, Any], errors: list[str]) -> None:
    """harness.yaml → pages: the shape app/harness/pages.py reads."""
    pages = harness.get("pages")
    if pages is None:
        return
    kinds = {"REPORT", "ESSAY", "ARTICLE", "GUIDE", "LETTER", "EMAIL", "CV", "NOTES", "STORY", "OTHER"}
    for where, names in (
        ("pages.kinds", (pages.get("kinds") or {}).keys()),
        ("pages.intent.open", ((pages.get("intent") or {}).get("open") or {}).keys()),
        ("pages.singleKinds", pages.get("singleKinds") or []),
        ("pages.templates", [k for k in (pages.get("templates") or {}) if k != "single"]),
    ):
        bad = sorted(set(names) - kinds)
        if bad:
            errors.append(f"harness.yaml: {where} has unknown kinds {bad}")
    if "OTHER" not in (pages.get("templates") or {}) or "single" not in (pages.get("templates") or {}):
        errors.append("harness.yaml: pages.templates needs OTHER and single")
    tier_keys = (
        "outputTokens",
        "sectionWords",
        "maxSections",
        "outlineTokens",
        "gistTokens",
        "tailChars",
        "selectionTokens",
        "repairReserve",
    )
    tiers = pages.get("tiers") or {}
    for name in ("LARGE", "SMALL"):
        t = tiers.get(name) or {}
        missing = [k for k in tier_keys if not (isinstance(t.get(k), int) and t[k] > 0)]
        if missing:
            errors.append(f"harness.yaml: pages.tiers.{name} needs positive whole numbers for {missing}")
        elif t["maxSections"] > 8:
            errors.append(f"harness.yaml: pages.tiers.{name}.maxSections is at most 8")
    for name in ("SHORT", "NORMAL", "LONG"):
        rng = (pages.get("length") or {}).get(name) or {}
        if not (isinstance(rng.get("min"), int) and isinstance(rng.get("max"), int) and 1 <= rng["min"] <= rng["max"]):
            errors.append(f"harness.yaml: pages.length.{name} needs 1 <= min <= max")
    if any(s.strip() == "## " or s == "\n## " for s in pages.get("stops") or []):
        errors.append("harness.yaml: pages.stops must not stop at a '## ' line (headings inside a section)")
    attempts = pages.get("maxAttempts") or {}
    if not all(isinstance(attempts.get(k), int) and attempts[k] >= 1 for k in ("PAGE_OUTLINE", "text")):
        errors.append("harness.yaml: pages.maxAttempts needs PAGE_OUTLINE and text (at least 1)")


def _suite_clock(raw: Any, where: str, errors: list[str]) -> dict[str, str] | None:
    """`clock: {now: <ISO date-time with offset>, timezone: <IANA name>}` → the fixed clock of a Model Test suite."""
    if raw is None:
        return None
    if not isinstance(raw, dict) or not raw.get("now"):
        errors.append(f"{where}: clock needs 'now' (an ISO date-time with an offset)")
        return None
    now, tz = str(raw["now"]), str(raw.get("timezone") or "Asia/Phnom_Penh")
    try:
        parsed = datetime.fromisoformat(now.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            raise ValueError("no offset")
        ZoneInfo(tz)
    except (ValueError, ZoneInfoNotFoundError) as e:
        errors.append(f"{where}: bad clock ({e})")
        return None
    return {"now": now, "timezone": tz}


def _load_suites(folder: Path, fixtures: dict[str, str], errors: list[str]) -> dict[str, EvalSuite]:
    suites: dict[str, EvalSuite] = {}
    for path in sorted((folder / "suites").glob("*.yaml")):
        where = f"evals/suites/{path.name}"
        data = yaml.safe_load(path.read_text("utf-8")) or {}
        seen: set[str] = set()
        cases: list[EvalCase] = []
        for raw in data.get("cases") or []:
            cid = raw.get("id")
            if not cid or cid in seen:
                errors.append(f"{where}: missing or duplicate case id '{cid}'")
                continue
            seen.add(cid)
            if raw.get("category") not in EVAL_CATEGORIES:
                errors.append(f"{where}: case '{cid}' has unknown category '{raw.get('category')}'")
            task_input = raw.get("taskInput") or {}
            fixture = task_input.get("lessonFixture")
            if fixture:
                if fixture not in fixtures:
                    errors.append(f"{where}: case '{cid}' uses missing fixture '{fixture}'")
                else:
                    task_input = {k: v for k, v in task_input.items() if k != "lessonFixture"}
                    task_input["lesson"] = fixtures[fixture]
                    raw = {**raw, "taskInput": task_input}
            for doc in raw.get("documents") or []:
                if doc not in fixtures:
                    errors.append(f"{where}: case '{cid}' uses missing fixture '{doc}'")
            cases.append(
                EvalCase(
                    id=cid,
                    category=raw.get("category", ""),
                    quick=bool(raw.get("quick")),
                    task=raw.get("task", "MESSAGE"),
                    raw=raw,
                )
            )
        suites[data.get("suite", path.stem)] = EvalSuite(
            id=data.get("suite", path.stem),
            version=int(data.get("version", 1)),
            cases=tuple(cases),
            clock=_suite_clock(data.get("clock"), where, errors),
        )
    return suites


def _check_catalog(catalog: dict[str, Any], guardrails: dict[str, Any], errors: list[str]) -> None:
    """catalog.yaml: known groups, EN + KM texts, one entry per guard category, reasons for every locked id."""
    from app.harness.switches import CODE_LOCKED, GROUPS

    def localized(v: Any) -> bool:
        return isinstance(v, dict) and all(isinstance(v.get(k), str) and v[k].strip() for k in ("EN", "KM"))

    groups = [g.get("id") for g in catalog.get("groups") or [] if isinstance(g, dict)]
    if groups != list(GROUPS):
        errors.append(f"catalog.yaml: groups must be {list(GROUPS)}, got {groups}")
    for g in catalog.get("groups") or []:
        if not (localized(g.get("title")) and localized(g.get("description"))):
            errors.append(f"catalog.yaml: group {g.get('id')} needs an EN + KM title and description")
    entries = catalog.get("rules") or {}
    for rid, e in entries.items():
        if not isinstance(e, dict) or e.get("group") not in GROUPS:
            errors.append(f"catalog.yaml: rule {rid} needs a group out of {list(GROUPS)}")
        elif not (localized(e.get("title")) and localized(e.get("description"))):
            errors.append(f"catalog.yaml: rule {rid} needs an EN + KM title and description")
        if not re.fullmatch(r"(guard|protect|quality|system)\.[a-z_]+", str(rid)):
            errors.append(f"catalog.yaml: rule id {rid!r} is not guard|protect|quality|system.<name>")
    cats = set((guardrails.get("categories") or {}).keys())
    for c in sorted(cats - {r.removeprefix("guard.") for r in entries if r.startswith("guard.")}):
        errors.append(f"catalog.yaml: guard category {c} has no entry guard.{c}")
    for rid in entries:
        if rid.startswith("guard.") and rid.removeprefix("guard.") not in cats:
            errors.append(f"catalog.yaml: {rid} is not a guardrails.yaml category")
    locked = catalog.get("locked") or {}
    for rid, reason in locked.items():
        if rid not in entries:
            errors.append(f"catalog.yaml: locked id {rid} is not a rule")
        if not localized(reason):
            errors.append(f"catalog.yaml: locked id {rid} needs an EN + KM reason")
    for rid in sorted(CODE_LOCKED - set(locked)):
        errors.append(f"catalog.yaml: {rid} is always locked by the code and needs a reason under `locked`")


def _check_web(harness: dict[str, Any], errors: list[str]) -> None:
    """web.engines: an engine order for EN and KM, numeric limits; web.wikipedia: a client name that carries no contact
    detail (no address, link or account: nothing personal goes to an outside service)."""
    web = harness.get("web") or {}
    eng = web.get("engines") or {}
    order = eng.get("order") or {}
    for lang in ("EN", "KM"):
        names = order.get(lang)
        if not (isinstance(names, list) and names and all(isinstance(n, str) and n for n in names)):
            errors.append(f"harness.yaml: web.engines.order.{lang} must be a non-empty list of engine names")
    for key in ("perMinute", "perHour"):
        for name, v in (eng.get(key) or {}).items():
            if not (isinstance(v, int) and v > 0):
                errors.append(f"harness.yaml: web.engines.{key}.{name} must be a positive whole number")
    b = eng.get("backoffMinutes") or {}
    if not (0 < float(b.get("first") or 0) <= float(b.get("max") or 0)):
        errors.append("harness.yaml: web.engines.backoffMinutes needs 0 < first <= max")
    for where, ua in (
        ("web.fetchUserAgent", web.get("fetchUserAgent")),
        ("web.wikipedia.userAgent", (web.get("wikipedia") or {}).get("userAgent")),
    ):
        if not ua or re.search(r"@|https?:|www\.|\.(com|org|net|io|dev)\b", str(ua)):
            errors.append(f"harness.yaml: {where} must name the client with no address, link or account")
    for lang, names in (eng.get("orderCurrent") or {}).items():
        if not (isinstance(names, list) and names and all(isinstance(n, str) and n for n in names)):
            errors.append(f"harness.yaml: web.engines.orderCurrent.{lang} must be a non-empty list of engine names")
    fresh = web.get("freshness") or {}
    bad_ranges = [x for x in fresh.get("timeRanges") or [] if x not in ("day", "week", "month", "year")]
    if bad_ranges:
        errors.append(f"harness.yaml: web.freshness.timeRanges takes day, week, month or year, not {bad_ranges}")
    lead = fresh.get("staleLead")
    if lead is not None and not (isinstance(lead, dict) and lead.get("EN") and "{year}" in str(lead.get("EN"))):
        errors.append("harness.yaml: web.freshness.staleLead needs an EN text with {year}")
    lang_cfg = harness.get("language") or {}
    for km, forms in (lang_cfg.get("khmerNames") or {}).items():
        if not (
            isinstance(km, str)
            and re.search(r"[ក-៿]", km)
            and isinstance(forms, list)
            and forms
            and all(isinstance(f, str) and f.strip() for f in forms)
        ):
            errors.append(f"harness.yaml: language.khmerNames.{km} needs a Khmer name and a list of English forms")
    for i, t in enumerate(lang_cfg.get("translationTerms") or []):
        try:
            ok = isinstance(t, dict) and re.compile(str(t.get("pattern") or "")).groups >= 1
        except re.error:
            ok = False
        texts = [v for k, v in (t.items() if isinstance(t, dict) else []) if k != "pattern"]
        if not ok or not texts or not all("{n}" in str(v) for v in texts):
            errors.append(
                f"harness.yaml: language.translationTerms[{i}] needs a pattern with a group and texts with {{n}}"
            )
    for key, v in (lang_cfg.get("lossyPivot") or {}).items():
        if not (isinstance(v, int) and v > 0):
            errors.append(f"harness.yaml: language.lossyPivot.{key} must be a positive whole number")


def rules_version(rules_dir: Path) -> str:
    h = hashlib.sha256()
    for p in sorted(x for x in rules_dir.rglob("*") if x.is_file() and not x.name.startswith(".")):
        h.update(str(p.relative_to(rules_dir)).encode())
        h.update(p.read_bytes())
    return "rules-" + h.hexdigest()[:12]


def sample_variables(mode: Mode, app_name: str) -> dict[str, object]:
    """Values used to render every mode once at load time (NORMAL answer length)."""
    return {
        "APP_NAME": app_name,
        "TODAY": "8 November 2026",
        "WEEKDAY": "Sunday",
        "TIMEZONE": "Asia/Phnom_Penh",
        "ANSWER_LANGUAGE": "English",
        "MAX_WORDS": mode.max_words,
        "COUNT": 5,
        "SOURCE_LANGUAGE": "English",
        "TARGET_LANGUAGE": "Khmer",
        "EMERGENCY_LINE": "",
    }


def system_message(system: SystemPrompt, mode: Mode, values: dict[str, object], with_example: bool = True) -> str:
    """system_prompt + '## Your task' + Instructions (+ '## Example'), HARNESS.md §7.7."""
    text = render(system.body, values) + "\n\n## Your task\n" + render(mode.instructions, values)
    if with_example and mode.example:
        text += "\n\n## Example\n" + render(mode.example, values)
    return text


def load_rules(rules_dir: Path, app_name: str = "Lumen") -> Rules:
    errors: list[str] = []
    if not rules_dir.is_dir():
        raise RulesInvalid([f"RULES_DIR {rules_dir} does not exist"])

    def yaml_file(name: str) -> dict[str, Any]:
        try:
            data = yaml.safe_load((rules_dir / name).read_text("utf-8"))
            if not isinstance(data, dict):
                raise ValueError("must be a mapping")
            return data
        except (OSError, ValueError, yaml.YAMLError) as e:
            errors.append(f"{name}: {e}")
            return {}

    harness = yaml_file("harness.yaml")
    guardrails = yaml_file("guardrails.yaml")
    models = yaml_file("models.yaml")
    catalog = yaml_file("catalog.yaml")
    system = _load_system(rules_dir / "system_prompt.md", errors)
    schemas = _load_schemas(rules_dir / "schemas", errors)
    modes: dict[str, Mode] = {}
    for path in sorted((rules_dir / "modes").glob("*.md")):
        mode = _load_mode(path, schemas, errors)
        if mode:
            modes[mode.id] = mode
    fixtures = {p.name: p.read_text("utf-8") for p in sorted((rules_dir / "evals" / "fixtures").glob("*.md"))}
    suites = _load_suites(rules_dir / "evals", fixtures, errors)
    patterns = _compile_all(harness, guardrails, errors)

    if harness.get("tokenEstimate"):
        for mode in modes.values():
            try:
                msg = system_message(system, mode, sample_variables(mode, app_name))
            except RulesRenderError as e:
                errors.append(f"modes/{mode.id}.md: {e}")
                continue
            tokens = est_tokens(msg, harness)
            if tokens > MAX_SYSTEM_TOKENS:
                errors.append(f"modes/{mode.id}.md: system message is ~{tokens} tokens (max {MAX_SYSTEM_TOKENS})")

    _check_catalog(catalog, guardrails, errors)
    _check_web(harness, errors)
    _check_pages(harness, errors)
    _check_calculator(harness, errors)
    _check_units(harness, errors)
    if errors:
        raise RulesInvalid(errors)
    return Rules(
        version=rules_version(rules_dir),
        loaded_at=datetime.now(UTC),
        system=system,
        modes=modes,
        schemas=schemas,
        harness=harness,
        guardrails=guardrails,
        models=models,
        suites=suites,
        fixtures=fixtures,
        patterns=patterns,
        catalog=catalog,
    )
