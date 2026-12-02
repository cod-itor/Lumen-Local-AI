"""POST /pages/plan, /pages/limits, /pages/docx-import and /pages/docx-export (docs/API_CONTRACT.md §6.13 "AI
service, internal")."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, Response

from app.auth import require_internal_token
from app.harness import pages
from app.state import rules

router = APIRouter(dependencies=[Depends(require_internal_token)])


@router.post("/pages/plan")
async def pages_plan(body: dict[str, Any] = Body(...)) -> dict[str, Any]:  # noqa: B008
    """`{user, disabledRules, provider, request}` → `{guard: {action, categories, refusal}, plan | null}`."""
    return await pages.plan_request(body, rules())


@router.post("/pages/limits")
async def pages_limits(body: dict[str, Any] = Body(...)) -> dict[str, Any]:  # noqa: B008
    """`{provider}` → `{available, maxSections, sectionWords, partChars, maxParts, beforeChars, khmerEdits}`."""
    return pages.limits(body.get("provider") or {}, rules())


# ---------------------------------------------------------------- Word files (no model, no database)


def _docx_cfg() -> dict[str, Any]:
    return (rules().harness.get("pages") or {}).get("docx") or {}


async def _off_loop(fn: Any, *args: Any) -> Any:
    """A conversion in a worker thread, within the time limit (pages.docx.timeoutSeconds)."""
    import asyncio

    from app.pages.docx_io import too_large

    try:
        return await asyncio.wait_for(asyncio.to_thread(fn, *args), float(_docx_cfg().get("timeoutSeconds", 30)))
    except TimeoutError as e:
        raise too_large("This Word file takes too long to convert.") from e


@router.post("/pages/docx-import")
async def docx_import(body: dict[str, Any] = Body(...)) -> dict[str, Any]:  # noqa: B008
    """`{path}` (relative to STORAGE_DIR, a .docx inside it) → `{markdown, lost}`."""
    from app.config import get_settings
    from app.errors import ServiceError
    from app.pages.docx_io import import_docx, too_large, unreadable

    raw = str(body.get("path") or "")
    root = get_settings().storage_dir.resolve()
    if not raw or not raw.lower().endswith(".docx") or raw.startswith(("/", "\\")):
        raise ServiceError("VALIDATION_ERROR", "path must be a .docx file inside the storage folder.", 400)
    path = (root / raw).resolve()
    if not path.is_relative_to(root):
        raise ServiceError("VALIDATION_ERROR", "path must be a .docx file inside the storage folder.", 400)
    cfg = _docx_cfg()
    try:
        size = path.stat().st_size
    except OSError as e:
        raise unreadable("The Word file was not found.") from e
    if size > int(cfg.get("maxBytes", 25 * 1024 * 1024)):
        raise too_large()
    data = path.read_bytes()
    return await _off_loop(import_docx, data, cfg)


@router.post("/pages/docx-export")
async def docx_export(body: dict[str, Any] = Body(...)) -> Response:  # noqa: B008
    """`{title, markdown, sources:[{n, title, url}]}` → the .docx bytes."""
    from app.pages.docx_io import DOCX_MIME, export_docx

    sources = [s for s in body.get("sources") or [] if isinstance(s, dict)]
    data = await _off_loop(
        export_docx, str(body.get("title") or ""), str(body.get("markdown") or ""), sources, _docx_cfg()
    )
    return Response(content=data, media_type=DOCX_MIME)
