"""Background removal with rembg and an explicit Apache-2.0 model (AI_SERVICE.md §10.2).

Never rembg's default `bria-rmbg` (CC BY-NC 4.0 weights).
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from app import features
from app.config import get_settings
from app.errors import ServiceError
from app.models import manager

_session: Any = None
_lock = asyncio.Semaphore(1)


def _remove(src: Path, dst: Path) -> dict[str, Any]:
    global _session
    from PIL import Image
    from rembg import new_session, remove

    name = get_settings().rembg_model
    if name not in features.REMBG_ALLOWED:
        raise ServiceError("FEATURE_UNAVAILABLE", f"Background model {name} is not allowed.", 503)
    if _session is None and features.rembg_model_file(name) is None:
        # rembg downloads a missing model inside new_session; a request must never do that (setup.sh does).
        raise features.unavailable("bgRemoval")
    with manager.using("rembg"):
        if _session is None:
            _session = new_session(name)
        with Image.open(src) as im:
            out = remove(im.convert("RGBA"), session=_session)
    dst.parent.mkdir(parents=True, exist_ok=True)
    out.save(dst, format="PNG")
    return {"width": out.width, "height": out.height}


def _unload() -> None:
    global _session
    _session = None


manager.register("rembg", _unload)


async def remove_background(src: Path, dst: Path) -> dict[str, Any]:
    if not await asyncio.to_thread(src.is_file):
        raise ServiceError("NOT_FOUND", "The image file is missing.", 404)
    async with _lock:
        return await manager.run_blocking(_remove, src, dst)  # the slot stays taken until the thread ends
