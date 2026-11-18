"""Small-model housekeeping (AI_SERVICE.md §12): idle unload and safe blocking calls.

The helper models (NLLB translation, Whisper, the VAD and the background-removal session) load on first use. Before
this module they then stayed in memory for the life of the process; on a 16 GB machine that is 1–2 GB sitting next to
the chat model for a feature used once. Each model registers an `unload` function here and reports use; a background
loop frees whatever has been idle longer than IDLE_UNLOAD_MINUTES (0 turns it off). The next use loads it again.
"""

from __future__ import annotations

import asyncio
import gc
import logging
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any

log = logging.getLogger("lumen.models")

_guard = threading.Lock()  # models are used from worker threads
_unloaders: dict[str, Callable[[], None]] = {}
_last_used: dict[str, float] = {}
_busy: dict[str, int] = {}


def register(name: str, unload: Callable[[], None]) -> None:
    with _guard:
        _unloaders[name] = unload


@contextmanager
def using(name: str) -> Iterator[None]:
    """Mark a model as in use for the duration of a call (it is never unloaded while busy)."""
    with _guard:
        _busy[name] = _busy.get(name, 0) + 1
        _last_used[name] = time.monotonic()
    try:
        yield
    finally:
        with _guard:
            _busy[name] -= 1
            _last_used[name] = time.monotonic()


def loaded() -> list[str]:
    with _guard:
        return sorted(_last_used)


def unload_idle(max_idle_s: float) -> list[str]:
    """Unload every registered model that is not busy and was last used more than `max_idle_s` ago."""
    now = time.monotonic()
    with _guard:
        due = [n for n, t in _last_used.items() if not _busy.get(n) and now - t >= max_idle_s and n in _unloaders]
        for n in due:
            del _last_used[n]
    for n in due:
        try:
            _unloaders[n]()
            log.info("unloaded idle model: %s", n)
        except Exception as e:  # noqa: BLE001 — housekeeping must never crash the service
            log.warning("unload of %s failed: %s", n, e)
    if due:
        gc.collect()
    return due


async def idle_loop(minutes: int) -> None:
    if minutes <= 0:
        return
    while True:
        await asyncio.sleep(60)
        await asyncio.to_thread(unload_idle, minutes * 60)


async def run_blocking[T](fn: Callable[..., T], *args: Any) -> T:
    """`asyncio.to_thread` that keeps waiting for the thread when the caller is cancelled.

    A thread cannot be stopped. With a plain `await to_thread(...)` inside `async with lock`, a cancelled request
    (client disconnected, backend timed out) released the lock while the model was still working, so the next
    request started a second heavy job beside it. Here the cancellation is delivered only after the thread ended.
    """
    task = asyncio.ensure_future(asyncio.to_thread(fn, *args))
    cancelled = False
    while not task.done():
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            if task.done():
                break
            cancelled = True
        except Exception:  # noqa: BLE001, S110 — the thread's own error is re-raised from task.result() below
            pass
    if cancelled:
        raise asyncio.CancelledError
    return task.result()
