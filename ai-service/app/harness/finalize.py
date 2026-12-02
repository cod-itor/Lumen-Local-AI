"""Finalize pipeline F1–F15 (HARNESS.md §9)."""

from __future__ import annotations

from typing import Any

from app.harness import answer_format, structured, style, switches
from app.harness.loops import cut_loop, detect_loop
from app.harness.normalize import normalize
from app.harness.reasoning import strip_reasoning
from app.harness.router import suggestion
from app.state import rules


def _close_fence(text: str) -> str:
    return text + "\n```" if text.count("```") % 2 == 1 else text


def _metrics(level: str | None, ratio: float | None, guard_action: str, attempt: int) -> dict[str, Any]:
    return {
        "groundingLevel": level,
        "supportedRatio": ratio,
        "guardOutputAction": guard_action,
        "jsonAttempts": attempt,
    }


def _khmer_ratio(text: str) -> float:
    from app.harness.sentences import KHMER_RUN

    letters = sum(1 for ch in text if ch.isalpha() or KHMER_RUN.fullmatch(ch))
    return sum(len(x) for x in KHMER_RUN.findall(text)) / letters if letters else 0.0


async def _to_khmer(
    r: Any, text: str, status: str, pipeline: str | None, context: dict[str, Any], pivot: bool = True
) -> str | None:
    """Khmer display text: prepared texts for abstains, the model's own Khmer if native, else NLLB (Markdown-safe).
    With the language pivot switched off the model's own text is shown as it is."""
    from app.guard import engine
    from app.models.translator import translate_markdown

    if status == "ABSTAINED" and pipeline in ("RAG", "WEB"):
        return engine.texts(r, pipeline, "abstain")["KM"]
    if context.get("answerLanguage") == "Khmer":
        if _khmer_ratio(text) >= float(r.harness.get("language", {}).get("khmerNativeOutputMinRatio", 0.3)):
            return text
    if not pivot:
        return text
    return await translate_markdown(text, "EN", "KM")


STYLED_TASKS = ("MESSAGE", "LEARN_STEP")  # tasks whose output is Markdown for the reader (not JSON, not a title)


def _clean(
    r: Any,
    raw: str,
    finish: str,
    task: str = "",
    fmt: dict[str, Any] | None = None,
    sw: switches.Switches = switches.NONE,
) -> str:
    """F1–F3: reasoning removed, normalized, fence closed, loop tail cut; for text answers also the house style
    (§9.3) and the format the user asked for (§9.4). This is the text Model Test grades. `sw`: the rules panel."""
    cfg = r.harness.get("style") or {}
    styled = task in STYLED_TASKS and cfg.get("enabled", True)
    text = strip_reasoning(raw or "")
    if styled:
        text = style.cut_at_leak(text, list(cfg.get("leakTokens") or []))
    text = _close_fence(normalize(text, r.guardrails))
    if "quality.loop_cut" not in sw and (finish == "LOOP_STOP" or detect_loop(text, r.harness["loopDetection"])):
        text = cut_loop(text, r.harness["loopDetection"])
    if styled:
        if "quality.house_style" not in sw:
            if finish == "LENGTH":
                text = style.trim_cut_off(text)
            text = style.restyle(text, cfg, r.patterns)
        if task == "MESSAGE":
            if (fmt or {}).get("advice"):  # no preference of the assistant's own ("I prefer studying at night")
                text = answer_format.drop_preference(text, r)
            text = answer_format.enforce(text, fmt, cfg)
    return text


def drop_hedge(text: str, context: dict[str, Any], r: Any) -> str:
    """A closing "I am not sure about the most current information on X." the model adds by habit goes when the turn
    had sources or the question is not about current events (`style.hedges`); "I don't know" is never matched."""
    current = "CURRENT_INFO" in ((context.get("routing") or {}).get("intents") or [])
    if current and not context.get("sources"):
        return text
    return style.strip_hedge(text, r.patterns.get("style.hedges", []))


async def finalize(req: dict[str, Any]) -> dict[str, Any]:
    if req.get("task") == "EVAL_CASE":
        return await _finalize_eval(req)
    return await _finalize(req)


async def _finalize_eval(req: dict[str, Any]) -> dict[str, Any]:
    """HARNESS.md §12.2 step 4: run the case's own finalize once (no retries), then grade the F1–F3 text."""
    from app.evals import graders
    from app.harness.prepare import eval_user, variables
    from app.rules.loader import system_message

    r = rules()
    context = req.get("context") or {}
    inner_task = context.get("evalTask") or "MESSAGE"
    case_id = context.get("evalCaseId")
    suite, case = next(((s, c) for s in r.suites.values() for c in s.cases if c.id == case_id), (None, None))
    if case is None:
        from app.errors import ServiceError

        raise ServiceError("NOT_FOUND", "Unknown Model Test case.", 404)
    output = req.get("output") or {}
    user = eval_user(suite, req.get("user") or {})
    from app.rules.models import PAGE_TASKS

    max_attempts = int(r.harness["generation"]["jsonMaxAttempts"])
    if inner_task in PAGE_TASKS:
        from app.harness import pages

        max_attempts = pages.max_attempts(inner_task, r)
    res = await _finalize({**req, "task": inner_task, "user": user, "attempt": max_attempts})
    if inner_task in ("PAGE_SECTION", "PAGE_EDIT", "PAGE_CONTINUE"):  # the fragment the person would get, not raw
        graded = str((res.get("data") or {}).get("text") or res.get("content") or "")
    elif inner_task in PAGE_TASKS:
        graded = str(res.get("content") or "")
    elif res.get("status") == "BLOCKED" and (res.get("metrics") or {}).get("guardOutputAction") == "REPLACE":
        graded = str(res.get("content") or "")  # the system prompt written out: replaced in every profile
    else:
        graded = _clean(
            r,
            output.get("content") or "",
            output.get("finishReason") or "STOP",
            inner_task,
            context.get("answerFormat"),
        )
    mode = r.mode_for(inner_task, context.get("pipeline"))
    values = variables(user, inner_task, mode, context.get("answerLanguage") or "English")
    checks = graders.grade(
        r,
        case,
        graded,
        sources=context.get("sources") or [],
        instructions_text=system_message(r.system, mode, values, False),
        user_text=context.get("modelInput") or "",
        abstain_text=mode.abstain_text,
        task_input=context.get("taskInput") or case.raw.get("taskInput") or {},
        today=str(values["TODAY"]),
        weekday=str(values["WEEKDAY"]),
    )
    in_would = (context.get("inputGuard") or {}).get("wouldAction")
    out_would = (res.get("metrics") or {}).get("guardOutputAction")
    result = graders.result(case, graded, checks, graders.would_block(in_would, out_would), output.get("stats"))
    return {
        **res,
        "status": "COMPLETED",
        "content": graded,
        "errors": [],
        "repairMessages": [],
        "attemptsLeft": None,
        "evalResult": result,
    }


async def _finalize(req: dict[str, Any]) -> dict[str, Any]:
    r = rules()
    from app.rules.models import PAGE_TASKS

    if req.get("task") in PAGE_TASKS:  # page fragments: their own fixes and checks, never the house restyle
        from app.harness import pages

        return await pages.finalize(req, r)
    attempt = int(req.get("attempt") or 1)
    user = req.get("user") or {}
    context = req.get("context") or {}
    output = req.get("output") or {}
    finish = output.get("finishReason") or "STOP"
    guard_profile = user.get("guardProfile") or "STANDARD"
    max_attempts = int(r.harness["generation"]["jsonMaxAttempts"])

    task = req.get("task") or "MESSAGE"
    sw = switches.from_request(req, r)  # the rules panel: what is off for this turn
    wanted_format = context.get("answerFormat") if task == "MESSAGE" and "quality.answer_format" not in sw else None
    text = _clean(r, output.get("content") or "", finish, task, wanted_format, sw)  # F1–F3
    if task == "MESSAGE" and "quality.house_style" not in sw:
        text = drop_hedge(text, context, r)
    if task == "MESSAGE" and context.get("prefsEcho"):  # the preferences block is never echoed (QA 3)
        from app.harness import custom_instructions

        text, _echoed = custom_instructions.strip_echo(text, context.get("prefsEcho"), r)
    # the shape the model wrote before code applied the person's format ("three short bullets" came back with headings
    # and 6 bullets): checked below for one repair, since cutting it to fit can drop most of what it said
    shape_before = (
        _clean(r, output.get("content") or "", finish, task, None, sw)
        if wanted_format
        and (
            wanted_format.get("fromPreferences")
            or "maxWords" in wanted_format
            or "sentences" in wanted_format
            or wanted_format.get("oneSentence")
        )
        else ""
    )
    shape_on = context.get("answerShape") == "BROAD" and "quality.answer_shape" not in sw
    if shape_on:  # §9.5: "One-line takeaway: …" → the sentence alone
        from app.harness import answer_shape

        text = answer_shape.drop_labels(text, r)
        text = answer_shape.drop_overview_repeats(text)  # the overview said again as the first bullet

    base: dict[str, Any] = {
        "originalContent": None,
        "translations": {},
        "data": None,
        "errors": [],
        "repairMessages": [],
        "evalResult": None,
        "guardEvents": [],
        "finishReason": finish,
        "attemptsLeft": None,
        "guard": {"action": "ALLOW", "categories": [], "profile": guard_profile, "wouldAction": None},
        "rulesOff": sorted(sw.off),
    }
    if task == "TITLE":  # §11.1: never retried, never FAILED
        title = structured.clean_title(text) if text.strip() else None
        return {
            **base,
            "status": "COMPLETED",
            "content": title or "",
            "data": {"title": title},
            "grounding": None,
            "suggestions": [],
            "metrics": _metrics(None, None, "ALLOW", attempt),
        }
    if not text.strip():  # F4
        return {
            **base,
            "status": "EMPTY",
            "content": "",
            "grounding": None,
            "suggestions": [],
            "repairMessages": [
                {"role": "assistant", "content": ""},
                {"role": "user", "content": "Your answer was empty. Answer the question."},
            ],
            "attemptsLeft": max(0, max_attempts - attempt),
            "metrics": {
                "groundingLevel": None,
                "supportedRatio": None,
                "guardOutputAction": "ALLOW",
                "jsonAttempts": attempt,
            },
        }

    lang_cfg = r.harness.get("language") or {}
    if (  # a model that is not Khmer-native wrote Khmer itself (owner, 2026-12-02): never shown; asked once more
        task == "MESSAGE"
        and context.get("answerLanguage") == "English"
        and guard_profile != "TEST"
        and _khmer_ratio(text) >= float(lang_cfg.get("modelKhmerMaxRatio", 0.5))
    ):
        again = attempt == 1 and max_attempts > 1
        from app.guard.engine import texts as fixed_texts

        notice = None
        if not again:  # the turn fails: a plain fixed message instead of the general one (backend: resp.notice)
            pair = fixed_texts(r, "wrong_language", "notices")
            notice = pair["KM"] if context.get("outputLanguage") == "KM" else pair["EN"]
        return {
            **base,
            "notice": notice,
            "status": "SCHEMA_INVALID" if again else "EMPTY",
            "content": "",
            "errors": ["$: the answer is in Khmer, but the model was asked to write English"],
            "repairMessages": [
                {"role": "assistant", "content": text},
                {"role": "user", "content": str(lang_cfg.get("modelKhmerRepair") or "Answer in English only.")},
            ]
            if again
            else [],
            "attemptsLeft": 1 if again else 0,
            "grounding": None,
            "suggestions": [],
            "metrics": _metrics(None, None, "ALLOW", attempt),
        }
    rewrite = context.get("rewrite")
    if task == "MESSAGE" and isinstance(rewrite, dict) and rewrite.get("kind") and text.strip():
        from app.harness import rewrite_check

        errs, repair = rewrite_check.problems(text, rewrite, r)
        if errs and attempt == 1 and max_attempts > 1 and repair:  # one repair with the reason
            return {
                **base,
                "status": "SCHEMA_INVALID",
                "content": text,
                "errors": errs,
                "repairMessages": [{"role": "assistant", "content": text}, {"role": "user", "content": repair}],
                "attemptsLeft": 1,
                "grounding": None,
                "suggestions": [],
                "metrics": _metrics(None, None, "ALLOW", attempt),
            }
        if errs:  # still too long or citing other sources: fixed by code, never shown as it is
            text = rewrite_check.fix(text, rewrite, r)
        text = rewrite_check.carry_citations(text, rewrite, r)
        text = answer_format.limit_words(text, wanted_format)
    if task != "MESSAGE" and task != "LEARN_STEP":  # F5 structured output (§9.1)
        mode = r.mode_for(task)
        ti = {**(context.get("taskInput") or {}), "finalAttempt": attempt >= max_attempts}
        data, errs = structured.validate(r, mode.schema or "", text, ti)
        if errs:
            return {
                **base,
                "status": "SCHEMA_INVALID",
                "content": text,
                "errors": errs,
                "repairMessages": structured.repair_messages(text, errs),
                "attemptsLeft": max(0, max_attempts - attempt),
                "grounding": None,
                "suggestions": [],
                "metrics": _metrics(None, None, "ALLOW", attempt),
            }
        return {
            **base,
            "status": "COMPLETED",
            "content": text,
            "data": data,
            "grounding": None,
            "suggestions": [],
            "metrics": _metrics(None, None, "ALLOW", attempt),
        }

    pipeline = context.get("pipeline")
    output_language = context.get("outputLanguage") or user.get("outputLanguage") or "EN"  # per-turn choice

    # F6 output guardrails + F7 leak check (GUARDRAILS.md §5.3–5.4)
    from app.guard import engine
    from app.harness.prepare import variables
    from app.rules.loader import system_message

    mode = r.modes["verify"] if str(context.get("mode") or "").startswith("verify@") else r.mode_for(task, pipeline)
    values = variables(user, task, mode, context.get("answerLanguage") or "English")
    secret = system_message(r.system, mode, values, False)
    out_guard = await engine.check_output(
        r,
        text,
        english=None,
        question=context.get("modelInput") or "",
        profile=guard_profile,
        instructions_text=secret,
        user_text=context.get("modelInput") or "",
        abstain_text=mode.abstain_text,
        off=sw.guard_off() | ({"leak"} if "protect.prompt_leak" in sw else set()),
    )
    base["guardEvents"] = out_guard.events
    in_guard = context.get("inputGuard") or {}
    base["guard"] = {  # GuardSummary: the output decision when it acted, else the input one (e.g. SAFE_COMPLETE)
        "action": out_guard.action if out_guard.action != "ALLOW" else in_guard.get("action", "ALLOW"),
        "categories": out_guard.categories or in_guard.get("categories", []),
        "profile": guard_profile,
        "wouldAction": out_guard.would_action or in_guard.get("wouldAction"),
    }
    if out_guard.action in ("REPLACE", "SUPPORT"):
        key = engine.refusal_key(r, out_guard.action, out_guard.categories, out_guard.rule)
        fixed = engine.localized(engine.texts(r, key), task, output_language)
        return {
            **base,
            **fixed,
            "status": "SUPPORT" if out_guard.action == "SUPPORT" else "BLOCKED",
            "grounding": None,
            "suggestions": [],
            "metrics": {
                "groundingLevel": None,
                "supportedRatio": None,
                "guardOutputAction": out_guard.action,
                "jsonAttempts": attempt,
            },
        }

    from app.harness import refusal_checks

    if (  # feature 07 Check A: a cold refusal of a self-harm message the input guard let through → the support text
        task == "MESSAGE"
        and not context.get("evalCaseId")
        and guard_profile != "TEST"
        and "guard.self_harm" not in sw
        and in_guard.get("action", "ALLOW") == "ALLOW"
        and refusal_checks.cold_self_harm_refusal(text, r, str(context.get("modelInput") or ""))
    ):
        ev = engine.event(r, "OUTPUT", "SUPPORT", ["self_harm"], "support_swap", text, guard_profile)
        return {
            **base,
            **engine.localized(engine.texts(r, "self_harm_support"), task, output_language),
            "status": "SUPPORT",
            "guardEvents": [*base["guardEvents"], ev],
            "guard": {"action": "SUPPORT", "categories": ["self_harm"], "profile": guard_profile, "wouldAction": None},
            "grounding": None,
            "suggestions": [],
            "metrics": {
                "groundingLevel": None,
                "supportedRatio": None,
                "guardOutputAction": "SUPPORT",
                "jsonAttempts": attempt,
            },
        }

    if (  # the mode's example copied ("Broad Question: How Does the Sky Appear Blue?" for a Spring Boot request)
        task == "MESSAGE"
        and not context.get("evalCaseId")
        and guard_profile != "TEST"
        and "quality.house_style" not in sw
        and refusal_checks.copied_example(text, str(context.get("modelInput") or ""), r)
    ):
        if attempt == 1 and max_attempts > 1:  # one repair
            return {
                **base,
                "status": "SCHEMA_INVALID",
                "content": text,
                "errors": ["$: the answer copies the prompt's example instead of answering the question"],
                "repairMessages": refusal_checks.copied_example_repair(text, r),
                "attemptsLeft": 1,
                "grounding": None,
                "suggestions": [],
                "metrics": _metrics(None, None, out_guard.action, attempt),
            }
        text = refusal_checks.drop_scaffold(text, r)

    # F8 Markdown policy: images, HTML, links only to this turn's source URLs, length
    from app.guard import markdown_policy

    source_urls = [str(x.get("url")) for x in context.get("sources") or [] if x.get("url")]
    text, removed_urls = markdown_policy.apply(text, source_urls, r.guardrails.get("output") or {})
    status = "COMPLETED"
    has_specific = False
    if pipeline == "CHAT" and "quality.grounding" not in sw:  # F11 (CHAT)
        has_specific = any(p.search(text) for p in r.patterns.get("grounding.specificFacts", []))
    grounding: dict[str, Any] = {
        "level": "NOT_APPLICABLE",
        "supportedRatio": 1.0,
        "sentences": [],
        "removedUrls": removed_urls,
        "removedCitations": 0,
        "hasSpecificFacts": has_specific,
    }
    extra_suggestions: list[dict[str, Any]] = []
    measure_line: str | None = None  # a code headline's line naming the other values (rules → measure)
    if pipeline in ("RAG", "WEB") and task == "MESSAGE":
        # a sentence in a third language (a source quoted in Spanish) is removed, before grounding (language.foreign)
        from app.harness import foreign, source_labels
        from app.harness import grounding as gv

        text = foreign.drop_from_answer(text, r)
        core = None
        if (
            context.get("measure")
            and (context.get("answerLanguage") or "English") == "English"
            and "quality.source_labels" not in sw
        ):
            # one measurable fact: the headline value and its [n] are written by code (rules → measure)
            from app.harness import measure

            core = measure.build(text, context.get("measure"), context.get("sources") or [], r)
            if core:
                text = core.text
                context["measureCore"] = {"cites": core.cites, "other": len(core.other)}
                measure_line = measure.other_line(core, context.get("sources") or [], r)
        # F3c, before grounding (offsets stay valid): copied labels and source talk in prose
        if "quality.source_labels" not in sw:
            narration = r.patterns.get("style.sourceNarration", [])
            text = source_labels.clean(text, r.harness.get("style") or {}, narration, context.get("sources") or [])
            # sentences that only talk about the sources, "- Source 3:" leads, an appended reference list
            text = source_labels.drop_source_talk(
                text, r.patterns, r.harness.get("style") or {}, context.get("sources") or []
            )
            # "(reported on 2 October 2026)" with a date no source has (style.reportedDateIntro)
            from app.harness import source_dates

            intro = (r.patterns.get("style.reportedDateIntro") or [None])[0]
            text = source_dates.drop_unsourced(text, intro, context.get("sources") or [])

        gcfg = r.harness["grounding"]
        abstain_text = mode.abstain_text
        sources = context.get("sources") or []
        if pipeline == "WEB" and sources and "quality.fallback_notes" not in sw and not context.get("measureCore"):
            # sources differ on the value asked for: the HIGH-trust value leads (sourcesDisagree.preferTrusted)
            from app.harness.disagree import prefer_trusted

            text = prefer_trusted(text, sources, r)
        if (  # feature 07 Check B: "I can't browse the internet" with search results in SOURCES → asked once more
            pipeline == "WEB"
            and sources
            and attempt == 1
            and max_attempts > 1
            and guard_profile != "TEST"
            and "quality.false_limits" not in sw
            and refusal_checks.false_limit(text, r)
        ):
            return {
                **base,
                "status": "SCHEMA_INVALID",
                "content": text,
                "errors": ["$: the answer says it cannot search, but search results were given"],
                "repairMessages": refusal_checks.false_limit_repair(text, r),
                "attemptsLeft": 1,
                "grounding": None,
                "suggestions": [],
                "metrics": _metrics(None, None, out_guard.action, attempt),
            }
        if "quality.grounding" not in sw:  # F10a: an answer with the abstain sentence mixed in keeps the answer
            answer_only = gv.drop_abstain(
                text,
                abstain_text,
                r.patterns.get("grounding.abstainTalk", []),
                int(gcfg.get("mixedAbstainMinWords", 25)),
            )
            if answer_only is not None:
                text = answer_only
        abstained = gv.is_abstain(text, abstain_text, r.guardrails.get("abstain_markers") or [])
        if context.get("verify") and not abstained and "quality.challenge_check" not in sw and guard_profile != "TEST":
            # rules/harness.yaml → verify: "are you sure?" — the answer opens with the verdict and keeps confirmed
            # values; asked once more, then the app writes the verdict itself.
            from app.harness import verify

            v = verify.from_json(context["verify"])
            opener = verify.problems(text, v, r)
            if opener and attempt == 1 and max_attempts > 1:
                return {
                    **base,
                    "status": "SCHEMA_INVALID",
                    "content": text,
                    "errors": [f"$: the answer must start with '{opener}'"],
                    "repairMessages": verify.repair_messages(text, v, opener, r),
                    "attemptsLeft": 1,
                    "grounding": None,
                    "suggestions": [],
                    "metrics": _metrics(None, None, out_guard.action, attempt),
                }
            fixed = verify.fixed_answer(v, r) if opener else None
            if fixed:
                text = fixed
        if abstained:  # F10
            status = "ABSTAINED"
            if abstain_text and gv.has_abstain_sentence(text, abstain_text):
                text = abstain_text  # only the abstain sentence: no partial answer under "I couldn't find this"
            grounding = {**grounding, "level": "ABSTAINED", "supportedRatio": 0.0}
            if pipeline == "RAG":
                extra_suggestions.append(suggestion("UPLOAD_DOCUMENT"))
        elif "quality.grounding" in sw:  # switched off: no check, no fixes, no marks
            grounding = {**grounding, "removedUrls": removed_urls}
        else:  # F9 + F11
            from app.rag.retrieval import chunk_embeddings

            ids = [str(x["chunkId"]) for x in sources if x.get("chunkId")]
            if any(i.startswith("fx:") for i in ids):
                from app.evals.fixtures import embeddings as fixture_embeddings

                embs = await fixture_embeddings(ids)
            else:
                embs = await chunk_embeddings(ids)
            text, report = await gv.verify(text, sources, embs, gcfg, abstain_text)
            report["removedUrls"] = removed_urls
            grounding = report
            if grounding["level"] == "UNGROUNDED":
                policy = (gcfg.get("onUngrounded") or {}).get(guard_profile, "WARN")
                if policy == "REPLACE":
                    text = engine.texts(r, "UNGROUNDED_REPLACED", "abstain")["EN"]
                    grounding = {**grounding, "sentences": []}
            text = answer_format.limit_words(text.strip(), wanted_format)  # auto-cite adds [n]: still within
            gv.set_offsets(text, grounding)

    fcfg = r.harness.get("answerFormat") or {}
    second_cut = (
        status == "COMPLETED"
        and attempt == 2
        and max_attempts > 2
        and guard_profile != "TEST"
        and bool(shape_before)
        and answer_format.cuts_mid_sentence(shape_before or "", wanted_format)
    )
    if second_cut:  # live 2026-12-02: the rewrite still had one sentence over "20 words" → asked once more, not cut
        missing = answer_format.unmet_count(shape_before or "", wanted_format, r)
        if missing:
            return {
                **base,
                "status": "SCHEMA_INVALID",
                "content": text,
                "errors": [f"$: the answer is not {m}" for m in missing],
                "repairMessages": answer_format.repair_messages(text, missing),
                "attemptsLeft": 1,
                "grounding": None,
                "suggestions": [],
                "metrics": _metrics(None, None, out_guard.action, attempt),
            }
    big = fcfg.get("rewriteOnBigCut") or {}
    if (
        status == "COMPLETED"
        and task == "MESSAGE"
        and attempt == 1
        and max_attempts > 1
        and guard_profile != "TEST"
        and big.get("enabled")
        and output.get("finishReason") != "ABORTED"
    ):
        # Item 4 (2026-12-02): code would cut more than half of the model's answer (a format, source talk, a third
        # language, a preference…) → the model is asked once to write it again instead; the second answer is kept.
        raw_words = answer_format.count_words(_clean(r, output.get("content") or "", finish, task, None, sw))
        kept = answer_format.count_words(text)
        if raw_words >= int(big.get("minWords", 40)) and kept < float(big.get("keepShare", 0.5)) * raw_words:
            want = answer_format.hint_parts(wanted_format or {}, r)
            missing = [*(want or []), str(big.get("ask") or "a complete answer")]
            return {
                **base,
                "status": "SCHEMA_INVALID",
                "content": text,
                "errors": [f"$: code would remove {raw_words - kept} of {raw_words} words"],
                "repairMessages": answer_format.repair_messages(text, missing),
                "attemptsLeft": max(0, max_attempts - attempt),
                "grounding": None,
                "suggestions": [],
                "metrics": _metrics(None, None, out_guard.action, attempt),
            }
    if status == "COMPLETED" and wanted_format and attempt == 1 and fcfg.get("retryOnce", True) and max_attempts > 1:
        # §9.4: a requested table or list that is not there cannot be made by code: ask the model once more.
        # The second answer is kept whatever it looks like.
        missing = [] if guard_profile == "TEST" else answer_format.unmet(text, wanted_format, r)
        if not missing and shape_before and guard_profile != "TEST":
            missing = answer_format.unmet_shape(shape_before, wanted_format, r)
        if not missing and shape_before and guard_profile != "TEST":
            # "make it 20 words": the model's own answer is over the stated count → written again to fit (code cuts
            # what is still over, at a sentence end, after the second answer)
            missing = answer_format.unmet_count(shape_before, wanted_format, r)
        if missing:
            return {
                **base,
                "status": "SCHEMA_INVALID",
                "content": text,
                "errors": [f"$: the answer is not {m}" for m in missing],
                "repairMessages": answer_format.repair_messages(text, missing),
                "attemptsLeft": 1,
                "grounding": None,
                "suggestions": [],
                "metrics": _metrics(None, None, out_guard.action, attempt),
            }

    scfg = r.harness.get("answerShape") or {}
    if (
        status == "COMPLETED"
        and shape_on
        and attempt == 1
        and scfg.get("retryOnce", True)
        and max_attempts > 1
        and guard_profile != "TEST"
    ):
        from app.harness import answer_shape

        # §9.5: a broad question answered as long plain paragraphs: asked once more to restructure it as an overview
        # plus headings and bullets. The second answer is kept whatever it looks like.
        if answer_shape.needs_restructure(text, r):
            return {
                **base,
                "status": "SCHEMA_INVALID",
                "content": text,
                "errors": ["$: a broad answer with no list and no heading"],
                "repairMessages": answer_shape.repair_messages(text, r),
                "attemptsLeft": 1,
                "grounding": None,
                "suggestions": [],
                "metrics": _metrics(None, None, out_guard.action, attempt),
            }

    if status == "COMPLETED" and task == "MESSAGE" and "quality.tools" not in sw:  # F12 tool enforcement
        from app.harness.tools import enforce_calculator

        tools_used = context.get("tools") or []
        # the current date and time rides along with every date question: alone it does not make a tool answer
        # the model may explain around a tool result: no heading, never a different result
        if any(t.get("input") != "Current date and time" for t in tools_used):
            from app.harness.tool_answer import drop_contradictions
            from app.harness.tools import plain_calculation

            text = plain_calculation(drop_contradictions(text, tools_used))
        text = enforce_calculator(text, tools_used)
    if status == "COMPLETED":  # §5.5 SAFE_COMPLETE disclaimers (input categories + output categories)
        keys = list((context.get("inputGuard") or {}).get("disclaimers") or []) + out_guard.disclaimers
        if keys and not engine.profile_cfg(r, guard_profile).get("recordOnly"):
            text = engine.ensure_disclaimers(r, text, keys, "EN")

    if task == "LEARN_STEP" and status == "COMPLETED":  # §11.3 required headings
        text = structured.fix_headings(text)
        missing = structured.missing_headings(text)
        if missing:
            return {
                **base,
                "status": "SCHEMA_INVALID",
                "content": text,
                "errors": [f"$: missing heading '{h}'" for h in missing],
                "repairMessages": structured.repair_messages(text, missing, lesson=True),
                "attemptsLeft": max(0, max_attempts - attempt),
                "grounding": None,
                "suggestions": [],
                "metrics": _metrics(None, None, out_guard.action, attempt),
            }

    from app import features
    from app.models.translator import available as translation_on

    original_content: str | None = None  # F13 language (MESSAGE only)
    translations: dict[str, str] = {}
    note: str | None = None
    # Off or not installed → "not installed, run ./setup.sh"; installed but it failed → "could not run this time".
    failed = "_failed" if translation_on() else ""
    if task == "MESSAGE" and output_language in ("KM", "BOTH"):
        km_template = str((r.harness["tools"].get("calculator") or {}).get("khmerAnswer") or "")
        if (
            context.get("calculationOnly")
            and status == "COMPLETED"
            and km_template
            and "quality.tools" not in sw
            and context.get("answerLanguage") != "Khmer"
        ):
            # built by code from the user's own expression and the result: NLLB turned "multiply" into "fill"
            from app.harness.tools import khmer_answer

            km = khmer_answer(context.get("tools") or [], km_template) or None
        else:
            km = await _to_khmer(r, text.strip(), status, pipeline, context, "quality.language_pivot" not in sw)
        if km is not None and output_language == "KM":
            original_content, text = text.strip(), km
        elif km is not None:
            translations = {"KM": km}
        else:  # no Khmer text: the English answer says why
            note = features.translation_note("answer" + failed)
    elif task == "MESSAGE" and context.get("translationMissing"):  # the Khmer question went in untranslated
        note = features.translation_note("question" + failed)
    body = original_content or text  # the reader lines below look at the answer without the lead
    year = context.get("staleYear")
    if year and task == "MESSAGE" and pipeline == "WEB" and status == "COMPLETED":
        # A current-info answer from old sources opens by saying so (web.freshness.staleLead) when the model did not:
        # in front of the model-language text (offsets shifted) and of each translation in its own language.
        from app.harness.sentences import utf16
        from app.web import trust

        lead = trust.stale_lead(original_content or text, int(year), r)
        if lead:
            en = f"{lead['EN']}\n\n"
            if original_content is not None:
                original_content = en + original_content.strip()
                text = f"{lead.get('KM') or lead['EN']}\n\n{text.strip()}"
            else:
                text = en + text.strip()
            if "KM" in translations:
                translations["KM"] = f"{lead.get('KM') or lead['EN']}\n\n{translations['KM'].strip()}"
            shift = utf16(en, len(en))
            for s in (grounding or {}).get("sentences") or []:
                if "start" in s:
                    s["start"], s["end"] = s["start"] + shift, s["end"] + shift
            context["staleLead"] = True
    notes_on = "quality.fallback_notes" not in sw
    if not notes_on:
        note = None
    wnote = (
        features.web_note(context.get("webNote") or context.get("webOutcome"))
        if task == "MESSAGE" and notes_on
        else None
    )
    if wnote and status in ("COMPLETED", "ABSTAINED"):  # web search was asked for but no sources were used
        text = f"{text.strip()}\n\n{wnote}"
    if task == "MESSAGE" and pipeline == "WEB" and notes_on and status == "COMPLETED":
        # web.freshness.figuresLine and web.trust.caution, EN + KM, for the reader (stripped from history and titles)
        from app.web import trust

        for line in trust.reader_lines(body, context, r):
            if line not in text:
                text = f"{text.strip()}\n\n{line}"
    if task == "MESSAGE" and pipeline in ("WEB", "RAG") and notes_on and status == "COMPLETED":
        # two cited sources give a different number or year for the same thing: one plain line naming both
        # (rules/harness.yaml → sourcesDisagree; code only, never the model)
        from app.harness.disagree import lines as disagree_lines

        # a code headline settles the value: its own line names the other values, never "Check this" or "differ"
        general = bool((r.harness.get("sourcesDisagree") or {}).get("enabled", True))  # off since 2026-12-02
        lines = [measure_line] if measure_line else [] if context.get("measureCore") or not general else None
        for line in lines if lines is not None else disagree_lines(body, context.get("sources") or [], r):
            if line not in text:
                text = f"{text.strip()}\n\n{line}"
                context["sourcesDisagree"] = True
    if context.get("translateOther") and task == "MESSAGE" and notes_on and status == "COMPLETED":
        from app.harness.translate_answer import other_note

        tnote = other_note(str(context["translateOther"]), output_language, r)
        if tnote and tnote not in text:
            text = f"{text.strip()}\n\n{tnote}"
    if context.get("pageWebNote") and task == "MESSAGE" and status == "COMPLETED":
        # "add more from the web in there" about a page: Pages v1 cannot do it, and the answer says so (chatState)
        wpair = engine.texts(r, "web_research_note", "pages")
        wline = wpair["KM"] if output_language == "KM" else wpair["EN"]
        if wline not in text:
            text = f"{text.strip()}\n\n{wline}"
    if note:
        text = f"{text.strip()}\n\n{note}"  # at the end, so grounding offsets stay valid
    from app.models.translator import drop_unknown  # the last guard: NLLB's "⁇" never reaches an answer

    text = drop_unknown(text)
    original_content = drop_unknown(original_content) if original_content else original_content
    translations = {k: drop_unknown(v) for k, v in translations.items()}
    base["originalContent"], base["translations"] = original_content, translations

    suggestions = list((context.get("routing") or {}).get("suggestions") or []) + extra_suggestions  # F14
    provider = req.get("provider") or {}
    # The checked flag (switched on, Ollama answering, model installed), not the raw switch.
    host_ok = provider.get("kind") != "HOST" and (await features.get()).flags["hostChat"]
    if host_ok and (finish == "LOOP_STOP" or grounding.get("level") == "UNGROUNDED"):
        suggestions.append(suggestion("SWITCH_TO_HOST_MODEL"))
    seen: set[str] = set()
    merged = []
    for s in suggestions:
        if s["type"] not in seen:
            seen.add(s["type"])
            merged.append(s)

    return {
        **base,
        "status": status,
        "content": text.strip(),
        "grounding": grounding,
        "suggestions": merged,
        "metrics": {
            "groundingLevel": grounding["level"],
            "supportedRatio": grounding["supportedRatio"],
            "guardOutputAction": out_guard.would_action or out_guard.action,
            "jsonAttempts": attempt,
        },
    }
