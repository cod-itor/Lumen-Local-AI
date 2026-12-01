"""POST /translate (AI_SERVICE.md §4.1): Markdown-safe EN ↔ KM translation."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends

from app import features
from app.auth import require_internal_token
from app.errors import ServiceError
from app.models.translator import available, translate_markdown

router = APIRouter(dependencies=[Depends(require_internal_token)])


@router.post("/translate")
async def translate(body: dict[str, Any] = Body(...)) -> dict[str, str]:  # noqa: B008
    src, tgt = body.get("source"), body.get("target")
    if {src, tgt} != {"EN", "KM"}:
        raise ServiceError("VALIDATION_ERROR", "source/target must be EN and KM.", 400)
    if not available():  # refused before any work
        raise features.unavailable("translation")
    out = await translate_markdown(str(body.get("text") or ""), src, tgt)
    if out is None:  # installed, but the model failed to load (logged by the translator): a retry can work
        raise ServiceError(
            "MODEL_UNAVAILABLE",
            "Khmer translation could not start this time. Try again in a minute.",
            503,
            {"retryable": True},
        )
    return {"text": out}
