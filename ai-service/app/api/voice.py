"""WS /voice/stream (AI_SERVICE.md §11.2, protocol API_CONTRACT §6.8) and POST /voice/tts (§11.3, off)."""

from __future__ import annotations

import asyncio
import hmac
import json
import logging
import time
from typing import Any

from fastapi import APIRouter, Body, Depends, WebSocket, WebSocketDisconnect

from app import features
from app.auth import require_internal_token
from app.config import get_settings
from app.errors import ServiceError
from app.voice import stt

log = logging.getLogger(__name__)
router = APIRouter()

MAX_CONNECTION_S = 300
KM_MISSING = "km-missing"  # AUTO detected Khmer, but the Khmer model is not installed
SLOTS = asyncio.Semaphore(2)  # at most 2 connections transcribing at once service-wide


def _authorized(ws: WebSocket) -> bool:
    got = ws.headers.get("x-internal-token") or ""
    expected = get_settings().internal_token
    return bool(got) and hmac.compare_digest(got.encode(), expected.encode())


async def _send(ws: WebSocket, msg: dict[str, Any]) -> None:
    await ws.send_text(json.dumps(msg, ensure_ascii=False))


def _unavailable(name: str) -> dict[str, Any]:
    body = features.refusal(name)  # voice and voiceKhmer are file-based: always notInstalled
    return {
        "type": "error",
        "code": body["code"],
        "message": body["message"],
        "details": body["details"],  # {feature: voice | voiceKhmer, reason}, so the client can tell them apart
    }


@router.websocket("/voice/stream")
async def voice_stream(ws: WebSocket) -> None:
    if not _authorized(ws):
        await ws.close(code=1008)
        return
    await ws.accept()
    if features.voice_off(get_settings()) is not None:
        await _send(ws, _unavailable("voice"))
        await ws.close(code=1000)
        return
    if SLOTS.locked():
        await _send(ws, {"type": "error", "code": "VOICE_BUSY", "message": "Voice is busy, try again in a moment."})
        await ws.close(code=1000)
        return
    async with SLOTS:
        try:
            await asyncio.wait_for(_session(ws), timeout=MAX_CONNECTION_S)
        except TimeoutError:
            await ws.close(code=1008, reason="Time limit")
        except WebSocketDisconnect:
            pass
        except Exception:
            log.exception("voice stream failed")
            try:
                await _send(ws, {"type": "error", "code": "INTERNAL_ERROR", "message": "Voice input failed."})
                await ws.close(code=1011)
            except Exception:  # noqa: BLE001 — the socket may already be gone
                log.debug("voice: close after error failed")


async def _session(ws: WebSocket) -> None:
    try:
        msg = json.loads(await ws.receive_text())
        rate = int(msg.get("sampleRate") or 16000)
    except (ValueError, KeyError, AttributeError, TypeError):  # not JSON, not an object, or a binary first frame
        msg, rate = {}, 0
    if msg.get("type") != "start" or rate != stt.SR:
        await _send(ws, {"type": "error", "code": "INTERNAL_ERROR", "message": "Send start with sampleRate 16000."})
        await ws.close(code=1008)
        return
    lang = str(msg.get("lang") or "AUTO").upper()
    if lang not in ("EN", "KM", "AUTO"):
        lang = "AUTO"
    khmer_ok = stt.khmer_available()
    if lang == "KM" and not khmer_ok:
        await _send(ws, _unavailable("voiceKhmer"))
        await ws.close(code=1000)
        return
    u = await asyncio.to_thread(stt.Utterances, lang)
    await asyncio.to_thread(stt._model, u.kind())  # load before "ready" so the first partial is quick
    await _send(ws, {"type": "ready"})

    lock = asyncio.Lock()  # one transcription at a time per connection
    partial_task: asyncio.Task | None = None

    async def detect(audio: Any) -> str:
        """AUTO: "en", "km", or KM_MISSING when the speech is Khmer and the Khmer model is not installed (the English
        model would write nonsense, so that utterance is dropped and the client is told)."""
        language, prob = await asyncio.to_thread(stt.detect, audio)
        if language == "km" and prob >= stt.KM_SWITCH_PROB:
            return "km" if khmer_ok else KM_MISSING
        return "en"

    async def maybe_detect() -> None:
        if u.lang != "AUTO" or u.detected is not None:
            return
        if u.samples() < stt.AUTO_DETECT_S * stt.SR:
            return
        u.detected = await detect(u.audio()[: int(stt.AUTO_DETECT_S * stt.SR)])

    async def partial() -> None:
        async with lock:
            await maybe_detect()
            audio = u.audio()
            if len(audio) < stt.SR // 2 or u.detected == KM_MISSING:
                return
            text, _ = await asyncio.to_thread(stt.transcribe, audio, u.kind(), u.language(), 1)
            if text and u.speaking:
                await _send(ws, {"type": "partial", "text": text})

    async def final() -> None:
        nonlocal partial_task
        if partial_task and not partial_task.done():
            partial_task.cancel()
        async with lock:
            if u.lang == "AUTO" and u.detected is None and u.samples() >= stt.SR:
                u.detected = await detect(u.audio())
            audio = u.take()
            if u.detected == KM_MISSING:
                u.detected = None  # the next utterance is detected again
                await _send(ws, _unavailable("voiceKhmer"))
                return
            if len(audio) < stt.SR // 4:
                return
            t0 = time.monotonic()
            text, language = await asyncio.to_thread(stt.transcribe, audio, u.kind(), u.language(), 5)
            log.info("voice final %.1fs audio in %.1fs (%s)", len(audio) / stt.SR, time.monotonic() - t0, language)
            if text:
                await _send(ws, {"type": "final", "text": text, "language": language})

    try:
        while True:
            m = await ws.receive()
            if m.get("type") == "websocket.disconnect":
                raise WebSocketDisconnect(m.get("code") or 1000)
            if m.get("bytes") is not None:
                for action in u.feed(m["bytes"]):
                    if action == "final":
                        await final()
                    elif partial_task is None or partial_task.done():
                        partial_task = asyncio.create_task(partial())
            elif m.get("text") is not None:
                if json.loads(m["text"]).get("type") == "stop":
                    if u.speaking or u.speech:
                        await final()
                    await ws.close(code=1000)
                    return
    finally:
        # Without this a partial transcription kept running (and then wrote to a closed socket) after the client left.
        if partial_task and not partial_task.done():
            partial_task.cancel()


@router.post("/voice/tts", dependencies=[Depends(require_internal_token)])
async def voice_tts(body: dict[str, Any] = Body(...)) -> None:  # noqa: B008
    """Read aloud is off in this build (Piper is GPL-3.0, MMS-TTS Khmer is CC-BY-NC); AI_SERVICE.md §11.3."""
    raise ServiceError("FEATURE_UNAVAILABLE", "Read aloud is not installed on this server.", 503)
