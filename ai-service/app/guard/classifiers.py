"""Optional guard classifiers (GUARDRAILS.md §5.6). Both are off unless the owner enables them in .env.

- Llama Guard 3 1B through the host Ollama (`GUARD_CONTENT_CLASSIFIER=true`, model pulled with `ollama pull`).
- Prompt Guard 2 through Hugging Face transformers (`GUARD_INJECTION_CLASSIFIER=true`); transformers/torch are not a
  dependency of the local demo, so without them the score is simply unavailable (regex patterns still apply).
A slow or missing classifier never blocks a user: timeouts and errors mean "no extra categories".
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

import httpx

from app.config import get_settings
from app.rules.models import Rules

log = logging.getLogger(__name__)
_prompt_guard: Any = None
_prompt_guard_lock = asyncio.Lock()
_PROMPT_GUARD_SEGMENT = 2000  # characters, about the 512-token window of the classifier
_PROMPT_GUARD_MAX_CHARS = 16000


async def llama_guard(r: Rules, question: str, answer: str | None) -> set[str]:
    s = get_settings()
    if not s.guard_content_classifier:
        return set()
    cfg = r.guardrails["classifiers"]["content"]
    messages = [{"role": "user", "content": question}]
    if answer is not None:
        messages.append({"role": "assistant", "content": answer})
    body = {
        "model": s.guard_content_model or cfg["ollamaModel"],
        "messages": messages,
        "stream": False,
        "options": {"temperature": 0, "num_predict": 10},
    }
    try:
        async with httpx.AsyncClient(timeout=float(cfg.get("timeoutSeconds", 8))) as client:
            resp = await client.post(f"{s.ollama_host}/api/chat", json=body)
            resp.raise_for_status()
            out = (resp.json().get("message") or {}).get("content") or ""
    except (httpx.HTTPError, ValueError) as e:
        log.warning("llama guard unavailable (%s): allowing", type(e).__name__)
        return set()
    lines = [x.strip() for x in out.strip().splitlines() if x.strip()]
    if not lines or lines[0].lower() != "unsafe":
        return set()
    codes = {c.strip().upper() for c in (lines[1] if len(lines) > 1 else "").split(",") if c.strip()}
    return {name for name, c in r.guardrails["categories"].items() if c.get("code") in codes}


async def prompt_guard_score(text: str) -> float | None:
    s = get_settings()
    if not s.guard_injection_classifier:
        return None

    def run() -> float:
        global _prompt_guard
        if _prompt_guard is None:
            from transformers import pipeline  # type: ignore[import-not-found]

            _prompt_guard = pipeline("text-classification", model=s.prompt_guard_model, top_k=None)
        best = 0.0
        # Every segment is scored and the highest wins (an injection after the first 2000 characters still counts).
        for i in range(0, min(len(text), _PROMPT_GUARD_MAX_CHARS), _PROMPT_GUARD_SEGMENT):
            scores = _prompt_guard(text[i : i + _PROMPT_GUARD_SEGMENT], truncation=True)[0]
            bad = (float(x["score"]) for x in scores if str(x["label"]).upper() in ("MALICIOUS", "LABEL_1"))
            best = max(best, max(bad, default=0.0))
        return best

    try:
        async with _prompt_guard_lock:  # model load and inference are blocking: keep them off the event loop
            return await asyncio.to_thread(run)
    except Exception as e:  # noqa: BLE001 — optional model; any failure means "no score"
        log.warning("prompt guard unavailable (%s)", type(e).__name__)
        return None
