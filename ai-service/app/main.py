"""Lumen AI service — FastAPI app (AI_SERVICE.md). Run: uv run uvicorn app.main:app --host 127.0.0.1 --port 8001"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app import db, features, state
from app.api import evals, guard, harness, images, models, pages, rag, system, translate, voice
from app.config import get_settings
from app.errors import install_error_handlers
from app.models import manager, ollama_runtime
from app.rules.loader import load_rules

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("lumen.ai")


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    s = get_settings()
    s.storage_dir.mkdir(parents=True, exist_ok=True)
    rules = load_rules(s.rules_dir, s.app_name)  # refuses to start on invalid rules (RULES.md §2)
    state.set_rules(rules)
    log.info("Rules loaded: %s (%d modes)", rules.version, len(rules.modes))
    await db.open_pool(s.database_url)
    # Starts without Ollama, models or SearXNG: those features are just off, one log line each with the reason.
    flags = await features.get(force=True)
    features.log_off(flags)
    if flags.flags["hostChat"]:  # never with AI_PROFILE=lite / FEATURE_HOST_CHAT=false or without the model
        asyncio.create_task(ollama_runtime.warm_up())  # noqa: RUF006
    if flags.flags["documents"]:  # the Model Test fixture corpus needs the embedding model
        from app.evals import fixtures

        asyncio.create_task(fixtures.warm_up())  # noqa: RUF006
    purger = asyncio.create_task(_purge_web_cache())
    idler = asyncio.create_task(manager.idle_loop(s.idle_unload_minutes))
    try:
        yield
    finally:
        purger.cancel()
        idler.cancel()
        await db.close_pool()


async def _purge_web_cache() -> None:
    """Every hour: delete WEB chunks older than the cache window (AI_SERVICE.md §7.5)."""
    from app.web.evidence import purge_old

    while True:
        try:
            hours = int(state.rules().harness["web"]["cacheHours"])
            n = await purge_old(hours)
            if n:
                log.info("purged %d old web chunks", n)
        except Exception as e:  # noqa: BLE001 — never let the purge loop die
            log.warning("web cache purge failed: %s", e)
        await asyncio.sleep(3600)


app = FastAPI(
    title="Lumen AI service", version="0.1.0", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None
)
install_error_handlers(app)
app.include_router(system.router)
app.include_router(models.router)
app.include_router(evals.router)
app.include_router(harness.router)
app.include_router(rag.router)
app.include_router(guard.router)
app.include_router(translate.router)
app.include_router(images.router)
app.include_router(voice.router)
app.include_router(pages.router)
