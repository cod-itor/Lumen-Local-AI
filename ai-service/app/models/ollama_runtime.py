"""Ollama chat runtime for SERVER generation (AI_SERVICE.md §6.1, §6.3)."""

from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import AsyncIterator
from typing import Any

import httpx
from ollama import AsyncClient, ResponseError

from app.config import get_settings
from app.harness import switches
from app.harness.budget import est_tokens
from app.harness.loops import LoopWatcher
from app.harness.reasoning import StreamReasoningFilter
from app.models import host_models
from app.state import rules

log = logging.getLogger("lumen.ollama")

Event = tuple[str, dict[str, Any]]
_READ_TIMEOUT_S = 300.0


class GenerationSlots:
    """FIFO-ish limit on concurrent server generations, with queue positions for `queued` events."""

    def __init__(self, size: int) -> None:
        self.size = size
        self.sem = asyncio.Semaphore(size)
        self.waiting: list[str] = []
        self.active = 0

    def position(self, turn_id: str) -> int:
        return self.waiting.index(turn_id) + 1 if turn_id in self.waiting else 0


_slots: GenerationSlots | None = None
_client: AsyncClient | None = None


def slots() -> GenerationSlots:
    global _slots
    size = int(rules().harness["generation"]["serverParallelTurns"])
    if _slots is None or _slots.size != size:
        _slots = GenerationSlots(size)
    return _slots


def client() -> AsyncClient:
    global _client
    if _client is None:
        # The library default is no timeout at all: a hung Ollama (stuck model load, swapping machine) held a
        # generation slot forever. `read` is the longest silence between chunks, which includes loading the model
        # and reading a long prompt before the first token.
        _client = AsyncClient(
            host=get_settings().ollama_host,
            timeout=httpx.Timeout(connect=5.0, read=_READ_TIMEOUT_S, write=30.0, pool=10.0),
        )
    return _client


def _options(params: dict[str, Any]) -> dict[str, Any]:
    opts = {
        "temperature": params["temperature"],
        "top_p": params["topP"],
        "num_predict": params["maxTokens"],
        "num_ctx": params["numCtx"],
        "repeat_penalty": params["repeatPenalty"],
    }
    if params.get("minP") is not None:
        opts["min_p"] = params["minP"]
    if params.get("stop"):
        opts["stop"] = params["stop"]
    if params.get("seed") is not None:
        opts["seed"] = params["seed"]
    return opts


_can_think: dict[str, bool] = {}


THINK_RETRY_S = 300.0  # a failed /api/show is asked again after this long (an Ollama update, a model pulled later)
_think_failed: dict[str, float] = {}  # model → time.monotonic() of the last failed /api/show


async def thinks(model: str) -> bool:
    """True when Ollama reports that the model can reason before answering. Asked once per model; a failure is
    remembered for THINK_RETRY_S, so an Ollama without /api/show capabilities costs one call, not one per turn."""
    if model in _can_think:
        return _can_think[model]
    failed = _think_failed.get(model)
    if failed is not None and time.monotonic() - failed < THINK_RETRY_S:
        return False
    try:
        info = await client().show(model)
    except Exception as e:  # noqa: BLE001 — an old Ollama or a missing model: behave as before
        log.info("Could not read capabilities of %s: %s", model, type(e).__name__)
        _think_failed[model] = time.monotonic()
        return False
    _think_failed.pop(model, None)
    _can_think[model] = "thinking" in (getattr(info, "capabilities", None) or [])
    return _can_think[model]


async def warm_up() -> None:
    s = get_settings()
    try:
        await client().chat(
            model=s.ollama_chat_model,
            messages=[{"role": "user", "content": "hi"}],
            options={"num_predict": 1},
            keep_alive=s.ollama_keep_alive,
        )
        log.info("Warmed up %s", s.ollama_chat_model)
    except Exception as e:  # noqa: BLE001 — warm-up is best effort
        log.warning("Warm-up skipped: %s", e)


async def generate(req: dict[str, Any]) -> AsyncIterator[Event]:
    s = get_settings()
    params = req["params"]
    profile = req.get("modelProfile") or {}
    guard = req.get("clientGuard") or {}
    stops: list[str] = list(params.get("stop") or [])
    guard_patterns = [re.compile(p, re.IGNORECASE | re.UNICODE) for p in guard.get("stopPatterns") or []]
    max_chars = int(guard.get("maxOutputChars") or 100_000)
    loop = LoopWatcher(guard.get("loop") or rules().harness["loopDetection"])
    loop_on = "quality.loop_cut" not in switches.from_request(req, rules())  # the rules panel
    hold = max((len(x) for x in stops), default=1) - 1

    sl = slots()
    turn_id = str(req.get("turnId"))
    sl.waiting.append(turn_id)
    try:
        while True:
            if sl.active < sl.size and sl.waiting and sl.waiting[0] == turn_id:
                await sl.sem.acquire()
                break
            yield "queued", {"position": sl.position(turn_id)}
            for _ in range(100):  # wake every 0.1 s, report every 10 s
                await asyncio.sleep(0.1)
                if sl.active < sl.size and sl.waiting and sl.waiting[0] == turn_id:
                    break
    finally:
        if turn_id in sl.waiting:
            sl.waiting.remove(turn_id)
    sl.active += 1

    start = time.monotonic()
    ttft: float | None = None
    visible = ""  # what the reader sees while streaming (reasoning hidden by the stream filter)
    raw_parts: list[str] = []  # everything the model wrote: finalize decides the saved answer from it
    raw_cut: int | None = None  # a cut made on `visible` (stop string, length limit), as a raw position
    emitted = 0
    finish = "STOP"
    last: Any = None
    filt = StreamReasoningFilter()
    try:
        kwargs: dict[str, Any] = {}
        if profile.get("disableThinking") == "OLLAMA_THINK_FALSE":
            kwargs["think"] = False
        elif profile.get("family", "default") == "default" and await thinks(req["target"]["model"]):
            # A model rules/models.yaml does not know. If it reasons first, the reasoning uses up the answer's
            # tokens and the user waits for nothing, so it is switched off like for the known families.
            kwargs["think"] = False
        fmt = req.get("outputSchema") if profile.get("jsonSchema") else None
        if not await host_models.loaded(req["target"]["model"]):  # the owner switched models: loading takes a while
            yield "status", {"stage": "LOADING_MODEL", "detail": req["target"]["model"]}
        stream = await client().chat(
            model=req["target"]["model"],
            messages=req["messages"],
            stream=True,
            options=_options(params),
            format=fmt,
            keep_alive=s.ollama_keep_alive,
            **kwargs,
        )
        stopped = False
        async for chunk in stream:
            last = chunk
            text = (chunk.message.content or "") if chunk.message else ""
            raw_parts.append(text)
            piece = filt.feed(text)
            if chunk.done:
                piece += filt.finish()
            if piece:
                if ttft is None:
                    ttft = time.monotonic() - start
                visible += piece
            # stop strings (some runtimes ignore them)
            for st in stops:
                i = visible.find(st) if st else -1
                if i != -1:
                    visible, finish, stopped = visible[:i], "STOP", True
                    raw_cut = filt.raw_index(i)
            if not stopped and any(p.search(visible) for p in guard_patterns):
                finish, stopped = "GUARD_STOP", True
            if not stopped and loop_on and loop.feed(visible):
                finish, stopped = "LOOP_STOP", True
            if not stopped and len(visible) > max_chars:
                visible, finish, stopped = visible[:max_chars], "LENGTH", True
                raw_cut = filt.raw_index(max_chars)
            safe_end = len(visible) if (stopped or chunk.done) else max(emitted, len(visible) - hold)
            if finish != "GUARD_STOP" and safe_end > emitted:
                yield "token", {"text": visible[emitted:safe_end]}
                emitted = safe_end
            if stopped:
                break
            if chunk.done:
                if chunk.done_reason == "length":
                    finish = "LENGTH"
                break
    except ResponseError as e:
        log.warning("Ollama error: %s", e)
        if e.status_code == 404:  # Ollama does not have this model
            body = host_models.not_installed(req["target"]["model"])  # Ollama answered, without this model
            yield "error", {"code": body.code, "message": body.message, **body.extra}
            return
        retry = e.status_code >= 500 if e.status_code else True
        yield "error", {"code": "MODEL_ERROR", "message": "The host model failed to answer.", "retryable": retry}
        return
    except httpx.TimeoutException as e:
        log.warning("Ollama timed out: %s", type(e).__name__)
        yield "error", {"code": "MODEL_ERROR", "message": "The host model took too long to answer.", "retryable": True}
        return
    except (ConnectionError, OSError, httpx.HTTPError) as e:  # httpx errors are not OSError subclasses
        log.warning("Ollama unreachable: %s", e)
        yield "error", {"code": "MODEL_UNAVAILABLE", "message": "The host model is not reachable.", "retryable": True}
        return
    finally:
        sl.active -= 1
        sl.sem.release()

    total = time.monotonic() - start
    out_tokens = getattr(last, "eval_count", None) if last is not None and last.done else None
    eval_ns = getattr(last, "eval_duration", None) if last is not None and last.done else None
    prompt_tokens = getattr(last, "prompt_eval_count", None) if last is not None and last.done else None
    if out_tokens is None:
        out_tokens = est_tokens(visible, rules().harness, messages=0)
    if eval_ns:
        tps = out_tokens / (eval_ns / 1e9)
    elif ttft is not None and total - ttft > 0:
        tps = out_tokens / (total - ttft)
    else:
        tps = None
    raw = "".join(raw_parts)
    yield (
        "done",
        {
            # The raw text (reasoning, code and all), cut where the shown text was cut: finalize's strip_reasoning
            # knows about code, the stream filter does not (HARNESS.md §8.1).
            "content": raw if raw_cut is None else raw[:raw_cut],
            "finishReason": finish,
            "stats": {
                "ttftMs": round(ttft * 1000) if ttft is not None else None,
                "tokensPerSec": round(tps, 1) if tps else None,
                "outputTokens": out_tokens,
                "promptTokens": prompt_tokens,
                "totalMs": round(total * 1000),
                "model": req["target"]["model"],
            },
        },
    )
