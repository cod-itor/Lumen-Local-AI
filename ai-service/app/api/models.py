"""/models/catalog and /models/profile (AI_SERVICE.md §4.1, HARNESS.md §2)."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from app import state
from app.auth import require_internal_token
from app.config import get_settings
from app.harness.profiles import resolve_profile
from app.models import host_models

router = APIRouter(prefix="/models", dependencies=[Depends(require_internal_token)])


class ProfileRequest(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    kind: Literal["HOST", "BROWSER", "LOCAL_OLLAMA", "REMOTE_URL"]
    model: str = Field(min_length=1, max_length=100)
    overrides: dict[str, Any] = Field(default_factory=dict)


@router.get("/catalog")
async def catalog() -> dict:
    s = get_settings()
    m = state.rules().models
    models = await host_models.chat_models()  # every installed chat model, the default first
    return {
        "host": {"available": bool(models), "models": models, "defaultModel": s.ollama_chat_model},
        "browser": {"models": m.get("browserCatalog") or []},
        "ollamaSuggestions": m.get("ollamaSuggestions") or [],
    }


@router.post("/profile")
async def profile(req: ProfileRequest) -> dict:
    models = state.rules().models
    if req.kind != "HOST":
        return resolve_profile(models, req.kind, req.model, req.overrides)
    return resolve_profile(models, req.kind, req.model, {**await host_profile(req.model), **req.overrides})


HOST_UNKNOWN_CONTEXT = 8192  # a model models.yaml does not know: its own length, at most this (16 GB memory plan)


async def host_profile(model: str) -> dict[str, Any]:
    """What Ollama says about one installed HOST model, as profile overrides (the request's own overrides still win):
    the context window is the model's own length when that is shorter than the profile's (a model models.yaml does
    not know: its own length, at most HOST_UNKNOWN_CONTEXT); a model that reasons gets `think: false` when its family
    does not say how. khmerNative stays as models.yaml says (false for a model it does not know)."""
    base = resolve_profile(state.rules().models, "HOST", model)
    i = await host_models.info(model)
    if i is None:
        return {}
    out: dict[str, Any] = {}
    known = base.get("family", "default") != "default"
    if i.context_length:
        out["contextWindow"] = min(i.context_length, base["contextWindow"] if known else HOST_UNKNOWN_CONTEXT)
    if not known and i.capabilities and "thinking" in i.capabilities and base.get("disableThinking") == "NONE":
        out["thinking"] = "FIELD"
        out["disableThinking"] = "OLLAMA_THINK_FALSE"
    return out
