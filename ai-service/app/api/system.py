"""/health, /capabilities, /status, /rules/reload (AI_SERVICE.md §4.1)."""

from __future__ import annotations

from fastapi import APIRouter, Depends

from app import db, state
from app import features as feature_flags
from app.auth import require_internal_token
from app.config import get_settings
from app.errors import ServiceError
from app.models import host_models
from app.rules.loader import RulesInvalid, load_rules

router = APIRouter(dependencies=[Depends(require_internal_token)])


@router.get("/health")
async def health() -> dict:
    s = get_settings()
    probe = (await feature_flags.get()).probe  # the cached probe: /health never adds its own call to Ollama
    return {
        "status": "ok",
        "ollama": probe.ollama_tags is not None,
        "db": await db.ping(),
        "profile": s.ai_profile,
    }


@router.get("/capabilities")
async def capabilities() -> dict:
    s = get_settings()
    f = await feature_flags.get()  # cached probe: at most one short look at Ollama / SearXNG per 10 s
    return {
        "profile": s.ai_profile,
        "features": dict(f.flags),
        "featureReasons": dict(f.causes),  # each false flag → notInstalled | notRunning (shared rules, Amendment 1)
        "hostChatModels": await host_models.chat_models(),  # every installed chat model, the default first
        "defaultChatModel": s.ollama_chat_model,
        "embedModel": s.ollama_embed_model,
        "embedDim": s.embed_dim,
        "rulesVersion": state.rules().version,
    }


@router.get("/status")
async def status() -> dict:
    f = await feature_flags.get()  # cached with the flags
    loaded = [dict(m) for m in f.probe.ollama_loaded]
    import sys

    from app.models import manager, ollama_runtime

    sl = ollama_runtime.slots()
    flux = sys.modules.get("app.images.flux")  # imported only once an image job ran
    lock = getattr(flux, "_lock", None)
    waiters = len(getattr(lock, "_waiters", None) or []) if lock is not None else 0
    return {
        "loadedModels": loaded,
        "featureReasons": dict(f.causes),  # the same map as /capabilities (shared rules, Amendment 1)
        "helperModels": manager.loaded(),  # NLLB / Whisper / rembg currently in memory (freed when idle)
        "queue": {
            "heavyJobsQueued": waiters,
            "heavyJobRunning": bool(lock is not None and lock.locked()),
            "serverTurnsActive": sl.active,
            "serverTurnsQueued": len(sl.waiting),
        },
    }


@router.post("/rules/reload")
async def reload_rules() -> dict:
    s = get_settings()
    try:
        new = load_rules(s.rules_dir, s.app_name)
    except RulesInvalid as e:
        raise ServiceError(
            "RULES_INVALID", "The new rules failed validation; the old rules stay active.", 422, {"errors": e.errors}
        ) from e
    state.set_rules(new)
    return {"rulesVersion": new.version, "loadedAt": new.loaded_at.isoformat().replace("+00:00", "Z")}


@router.get("/rules/catalog")
async def rules_catalog() -> dict:
    """The rules panel: every rule the harness applies, grouped, EN + KM, with locks (rules/catalog.yaml)."""
    from app.harness import switches

    return switches.catalog(state.rules())
