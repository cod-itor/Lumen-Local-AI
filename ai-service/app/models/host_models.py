"""The chat models installed in the host's Ollama (owner 2026-12-02: "there are a couple of models on my laptop … why
can I only use one"). Pure lookups, decided from Ollama's own data, never from model names we guess:

- `chat_models`: every installed model whose /api/show `capabilities` has "completion" (embedding-only models are
  left out), the default chat model (OLLAMA_CHAT_MODEL) first. Cached for LIST_TTL_S, so a model pulled a moment ago
  appears soon.
- `info`: one model's capabilities and context length (/api/show), cached for LIST_TTL_S.
- `require`: FEATURE_UNAVAILABLE with the model's name when a HOST turn asks for a model that is not installed.
- `loaded`: whether the model is in memory now (/api/ps, never cached), for the LOADING_MODEL status.
"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass
from typing import Any

import httpx

from app import features
from app.errors import ServiceError

log = logging.getLogger(__name__)

LIST_TTL_S = 30.0
SHOW_TIMEOUT_S = 3.0


@dataclass(frozen=True)
class ModelInfo:
    capabilities: tuple[str, ...] | None  # None: an old Ollama that does not report them
    context_length: int | None


_info: dict[str, tuple[float, ModelInfo | None]] = {}
_list: tuple[float, tuple[str, ...], list[str]] | None = None  # (time, tags it was built from, models)
_lock = asyncio.Lock()


def reset() -> None:
    global _list
    _info.clear()
    _list = None


async def _show(model: str) -> dict[str, Any] | None:
    s = features.get_settings()
    try:
        async with httpx.AsyncClient(timeout=SHOW_TIMEOUT_S) as c:
            r = await c.post(f"{s.ollama_host}/api/show", json={"model": model})
            r.raise_for_status()
            data = r.json()
            return data if isinstance(data, dict) else None
    except (httpx.HTTPError, ValueError) as e:
        log.info("Could not read %s from Ollama: %s", model, type(e).__name__)
        return None


def _parse(data: dict[str, Any]) -> ModelInfo:
    caps = data.get("capabilities")
    ctx = None
    for key, value in (data.get("model_info") or data.get("modelinfo") or {}).items():
        if str(key).endswith(".context_length") and isinstance(value, int | float):
            ctx = int(value)
            break
    return ModelInfo(tuple(str(c) for c in caps) if isinstance(caps, list) else None, ctx)


async def info(model: str) -> ModelInfo | None:
    """The model's capabilities and context length; None when Ollama does not know it or does not answer."""
    hit = _info.get(model)
    if hit is not None and time.monotonic() - hit[0] < LIST_TTL_S:
        return hit[1]
    data = await _show(model)
    out = _parse(data) if data is not None else None
    _info[model] = (time.monotonic(), out)
    return out


def can_chat(i: ModelInfo | None) -> bool:
    """Ollama says it completes text. An Ollama without `capabilities` (older than 0.6.4): an embedding-only model
    has no context to chat in, so only a model that answered /api/show counts."""
    if i is None:
        return False
    if i.capabilities is None:
        return True
    return "completion" in i.capabilities


def _same(a: str, b: str) -> bool:
    return a == b or a == f"{b}:latest" or b == f"{a}:latest"


async def chat_models() -> list[str]:
    """Installed chat models, the default first (as Ollama names them; "llama3.2:latest" is shown as "llama3.2" when
    that is how OLLAMA_CHAT_MODEL names it). Empty when host chat is switched off or Ollama does not answer."""
    s = features.get_settings()
    if not features.host_chat_switch(s):
        return []
    return await from_tags((await features.get()).probe.ollama_tags, s.ollama_chat_model)


async def from_tags(tags: tuple[str, ...] | None, default: str) -> list[str]:
    """The chat models among Ollama's tags (cached for LIST_TTL_S per tag list). Also used by features.get: host chat
    is on when any chat model is installed, not only the default (backend 2026-12-02)."""
    global _list
    if not tags:
        return []
    now = time.monotonic()
    if _list is not None and _list[1] == tags and now - _list[0] < LIST_TTL_S:
        return list(_list[2])
    async with _lock:
        infos = await asyncio.gather(*(info(t) for t in tags))
        names = [t for t, i in zip(tags, infos, strict=True) if can_chat(i)]
        first = [default] if any(_same(n, default) for n in names) else []
        rest = sorted(n for n in names if not _same(n, default))
        _list = (time.monotonic(), tags, first + rest)
    return list(_list[2])


def not_installed(model: str) -> ServiceError:
    return ServiceError(
        "FEATURE_UNAVAILABLE",
        f"{model} is not installed on this computer.",
        503,
        {"retryable": False, "details": {"feature": "hostChat", "reason": features.NOT_INSTALLED, "model": model}},
    )


async def require(model: str, settings: Any = None) -> None:
    """Before a HOST generation: host chat switched on, Ollama answering, and this model installed (a fresh look
    before refusing, so a model pulled a moment ago is not refused from an old list)."""
    s = settings or features.get_settings()
    if not features.host_chat_switch(s):
        raise features.unavailable("hostChat")
    f = await features.get()
    tags = f.probe.ollama_tags
    if tags is None or not features.installed(tags, model):
        f = await features.get(force=True)
        tags = f.probe.ollama_tags
    if tags is None:
        raise features.unavailable("hostChat", f)  # notRunning: Ollama does not answer
    if not features.installed(tags, model):
        raise not_installed(model)


async def _ps() -> list[dict[str, Any]] | None:
    s = features.get_settings()
    try:
        async with httpx.AsyncClient(timeout=features.OLLAMA_TIMEOUT_S) as c:
            r = await c.get(f"{s.ollama_host}/api/ps")
            r.raise_for_status()
            models = r.json().get("models") or []
    except (httpx.HTTPError, ValueError, AttributeError):
        return None
    return [m for m in models if isinstance(m, dict)]


async def loaded(model: str) -> bool:
    """True when the model is in memory now. An Ollama that does not answer /api/ps counts as loaded (no status)."""
    models = await _ps()
    if models is None:
        return True
    names = {str(m.get(k)) for m in models for k in ("name", "model") if m.get(k)}
    return any(_same(n, model) for n in names)
