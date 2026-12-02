"""Honest feature flags and clean refusals (AI_SERVICE.md §1). No test needs Ollama, SearXNG, the network or a model:
model folders are fake files in tmp_path and the network probe is replaced."""

from __future__ import annotations

import asyncio
import importlib.util
import json
import logging
import os
import sys
import time
import types
from pathlib import Path

import httpx
import numpy as np
import pytest

from app import features
from app.config import Settings
from app.errors import ServiceError
from app.features import Probe

BASE = {
    "ai_profile": "full",
    "ollama_chat_model": "llama3.2",
    "ollama_embed_model": "embeddinggemma",
    "whisper_en_model": "small",
    "image_backend": "mflux",
    "rembg_model": "isnet-general-use",
    "guard_injection_classifier": False,
    "guard_content_classifier": False,
    "feature_host_chat": None,
    "feature_documents": None,
    "feature_web_search": None,
    "feature_translation": None,
    "feature_voice": None,
    "feature_images": None,
    "feature_bg_removal": None,
    "feature_tts": None,
}
TAGS = ("llama3.2:latest", "embeddinggemma:latest")
MSG = features.MESSAGES

NR = {  # the exact notRunning messages (shared rules, Amendment 1)
    "hostChat": "Chat with the built-in model cannot be used right now because Ollama is not running. "
    "Run ./start.sh in the Lumen folder.",
    "documents": "Documents cannot be used right now because Ollama is not running. "
    "Run ./start.sh in the Lumen folder.",
    "webSearch": "Web search cannot be used right now because Ollama is not running. "
    "Run ./start.sh in the Lumen folder.",
    "webSearch/searxng": "Web search cannot be used right now because the search service is not running. "
    "Run ./start.sh in the Lumen folder.",
}


def details(name: str, reason: str = "notInstalled") -> dict:
    return {"feature": name, "reason": reason}


def up(**kw) -> Probe:
    return Probe(**{"at": time.monotonic(), "ollama_tags": TAGS, "searxng_up": True, **kw})


def cfg(tmp_path: Path, **kw) -> Settings:
    m = tmp_path / "models"
    return Settings(
        _env_file=None,
        internal_token=os.environ["INTERNAL_TOKEN"],
        models_dir=m,
        translation_model_dir=m / "nllb",
        whisper_km_model_dir=m / "km",
        image_model_dir=m / "flux",
        **{**BASE, **kw},
    )


def put(d: Path, *names: str, size: int = 10) -> None:
    for n in names:
        p = d / n
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"x" * size)


def flux(d: Path, skip: str | None = None) -> None:
    for part, shards in {"transformer": ["0.safetensors", "1.safetensors"], "text_encoder": ["0.safetensors"]}.items():
        (d / part).mkdir(parents=True, exist_ok=True)
        put(d / part, *[x for x in shards if f"{part}/{x}" != skip])
        index = {"metadata": {}, "weight_map": {f"w{i}": x for i, x in enumerate(shards)}}
        (d / part / "model.safetensors.index.json").write_text(json.dumps(index))
    put(d / "vae", "0.safetensors")  # no index: any weights file counts
    if skip != "tokenizer":
        put(d / "tokenizer", "tokenizer.json")


def install_all(s: Settings, rembg_home: Path) -> None:
    put(s.translation_model_dir, "model.bin", "sentencepiece.bpe.model", "shared_vocabulary.json", "config.json")
    put(features.whisper_en_dir(s), "model.bin", "config.json", "tokenizer.json", "vocabulary.txt")
    put(s.whisper_km_model_dir, "model.bin", "config.json", "tokenizer.json", "vocabulary.json")
    flux(s.image_model_dir)
    put(rembg_home / "models" / "isnet-general-use", "isnet-general-use.onnx", size=features.REMBG_MIN_BYTES)


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path):
    """rembg folders inside tmp_path (never the real ~/.u2net), libraries present, no cached probe."""
    monkeypatch.delenv("U2NET_HOME", raising=False)
    monkeypatch.delenv("REMBG_HOME", raising=False)
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "xdg"))
    monkeypatch.setattr(features, "_module", lambda name: True)
    features.reset()
    yield
    features.reset()


@pytest.fixture
def rembg_home(tmp_path) -> Path:
    return tmp_path / "xdg" / "rembg"


@pytest.fixture
def live(monkeypatch, tmp_path, rembg_home):
    """features.get() with these settings and a replaceable probe; returns a setter for both."""
    state = {"s": cfg(tmp_path), "probe": up(), "calls": 0}
    install_all(state["s"], rembg_home)

    async def fake_probe(_s):
        state["calls"] += 1
        return Probe(**{**state["probe"].__dict__, "at": time.monotonic()})

    monkeypatch.setattr(features, "get_settings", lambda: state["s"])
    monkeypatch.setattr(features, "take_probe", fake_probe)
    return state


# ---------------------------------------------------------------- folder checks


def test_folder_state(tmp_path):
    need = ("model.bin", ("a.json", "a.txt"))
    d = tmp_path / "m"
    assert features.folder_state(d, need) == "missing"
    d.mkdir()
    assert features.folder_state(d, need) == "missing"  # an empty folder is not "incomplete"
    put(d, "model.bin")
    assert features.folder_state(d, need) == "incomplete"
    put(d, "a.txt")
    assert features.folder_state(d, need) == "installed"  # either name of an alternative counts
    put(d, "model.bin", size=0)
    assert features.folder_state(d, need) == "incomplete"  # an empty file is a cut download


def test_flux_state(tmp_path):
    d = tmp_path / "flux"
    assert features.flux_state(d) == "missing"
    flux(d)
    assert features.flux_state(d) == "installed"
    for skip in ("transformer/1.safetensors", "text_encoder/0.safetensors", "tokenizer"):
        other = tmp_path / skip.replace("/", "_")
        flux(other, skip=skip)
        assert features.flux_state(other) == "incomplete", skip
    only_transformer = tmp_path / "half"
    put(only_transformer / "transformer", "0.safetensors")
    assert features.flux_state(only_transformer) == "incomplete"  # the old check said "ready" here


def test_rembg_locations_follow_rembg(monkeypatch, tmp_path):
    name = "isnet-general-use"
    xdg = tmp_path / "xdg"
    assert features.rembg_candidates(name) == [
        xdg / "rembg" / "models" / name / f"{name}.onnx",
        xdg / ".u2net" / f"{name}.onnx",
    ]
    monkeypatch.setenv("REMBG_HOME", str(tmp_path / "r"))
    assert features.rembg_candidates(name)[0] == tmp_path / "r" / "models" / name / f"{name}.onnx"
    monkeypatch.setenv("U2NET_HOME", str(tmp_path / "u"))  # U2NET_HOME wins over REMBG_HOME, like rembg
    assert features.rembg_candidates(name) == [
        tmp_path / "u" / "models" / name / f"{name}.onnx",
        tmp_path / "u" / f"{name}.onnx",
    ]
    monkeypatch.delenv("U2NET_HOME")
    monkeypatch.delenv("REMBG_HOME")
    monkeypatch.delenv("XDG_DATA_HOME")
    home = Path.home()
    assert features.rembg_candidates(name) == [
        home / ".rembg" / "models" / name / f"{name}.onnx",
        home / ".u2net" / f"{name}.onnx",
    ]


def test_rembg_old_flat_file_counts_and_a_stub_does_not(tmp_path):
    legacy = tmp_path / "xdg" / ".u2net"
    put(legacy, "isnet-general-use.onnx", size=100)
    assert features.rembg_model_file("isnet-general-use") is None  # cut short
    put(legacy, "isnet-general-use.onnx", size=features.REMBG_MIN_BYTES)
    assert features.rembg_model_file("isnet-general-use") == legacy / "isnet-general-use.onnx"


def test_rembg_stub_in_the_first_location_hides_a_complete_old_copy(tmp_path, rembg_home):
    """rembg loads the first file that exists, whatever its size: a stub there means background removal is off."""
    name = "isnet-general-use"
    put(tmp_path / "xdg" / ".u2net", f"{name}.onnx", size=features.REMBG_MIN_BYTES)  # complete, second location
    put(rembg_home / "models" / name, f"{name}.onnx", size=100)  # cut short, first location
    assert features.rembg_first_existing(name) == rembg_home / "models" / name / f"{name}.onnx"
    assert features.rembg_model_file(name) is None
    assert features.evaluate(cfg(tmp_path), up()).flags["bgRemoval"] is False


# ---------------------------------------------------------------- flags


def test_everything_installed(tmp_path, rembg_home):
    s = cfg(tmp_path)
    install_all(s, rembg_home)
    f = features.evaluate(s, up())
    assert list(f.flags) == list(features.NAMES)
    off = {k for k, v in f.flags.items() if not v}
    assert off == {"tts", "guardClassifier"}


def test_nothing_installed(tmp_path):
    f = features.evaluate(cfg(tmp_path), Probe(at=1.0, ollama_tags=(), searxng_up=True))
    assert not any(v for k, v in f.flags.items())
    assert f.causes == {n: "notInstalled" for n in features.NAMES}  # all of it needs ./setup.sh
    assert f.programs == {}
    assert "embedding model embeddinggemma is not installed" in f.reasons["documents"]
    assert f.reasons["webSearch"].startswith("needs Documents")


NO_CHAT, NO_EMBED = ("embeddinggemma:latest",), ("llama3.2:latest",)
OLLAMA, SEARCH = "Ollama", "the search service"


@pytest.mark.parametrize(
    ("name", "settings", "probe", "cause", "program"),
    [
        # hostChat: answering with the model, answering without it, not answering, switched off
        ("hostChat", {}, {}, None, None),
        ("hostChat", {}, {"ollama_tags": ("llama3.2",)}, None, None),  # with or without :latest
        ("hostChat", {}, {"ollama_tags": NO_CHAT}, "notInstalled", None),
        ("hostChat", {}, {"ollama_tags": None}, "notRunning", OLLAMA),  # cannot tell if the model is there
        ("hostChat", {"feature_host_chat": False}, {}, "notInstalled", None),
        ("hostChat", {"feature_host_chat": False}, {"ollama_tags": None}, "notInstalled", None),  # the switch wins
        ("hostChat", {"ai_profile": "lite"}, {"ollama_tags": None}, "notInstalled", None),
        # documents (no switch of its own)
        ("documents", {}, {}, None, None),
        ("documents", {}, {"ollama_tags": NO_EMBED}, "notInstalled", None),
        ("documents", {}, {"ollama_tags": None}, "notRunning", OLLAMA),
        ("documents", {"feature_web_search": False, "feature_host_chat": False}, {}, None, None),
        ("documents", {"feature_documents": False}, {}, "notInstalled", None),
        ("documents", {"feature_documents": False}, {"ollama_tags": None}, "notInstalled", None),  # skipped, no Ollama
        # webSearch needs the embedding model (Ollama) and SearXNG
        ("webSearch", {}, {}, None, None),
        ("webSearch", {}, {"ollama_tags": NO_EMBED}, "notInstalled", None),
        ("webSearch", {}, {"ollama_tags": None}, "notRunning", OLLAMA),
        ("webSearch", {}, {"searxng_up": False}, "notRunning", SEARCH),
        ("webSearch", {}, {"ollama_tags": None, "searxng_up": False}, "notRunning", OLLAMA),
        ("webSearch", {}, {"ollama_tags": NO_EMBED, "searxng_up": False}, "notInstalled", None),  # setup comes first
        ("webSearch", {"feature_web_search": False}, {}, "notInstalled", None),
        ("webSearch", {"feature_web_search": False}, {"ollama_tags": None, "searxng_up": None}, "notInstalled", None),
        ("webSearch", {"feature_documents": False}, {}, "notInstalled", None),  # follows documents
        ("webSearch", {"feature_documents": False}, {"ollama_tags": None, "searxng_up": False}, "notInstalled", None),
    ],
)
def test_network_flags_in_every_state(tmp_path, name, settings, probe, cause, program):
    f = features.evaluate(cfg(tmp_path, **settings), up(**probe))
    assert f.flags[name] is (cause is None)
    assert f.causes.get(name) == cause and f.programs.get(name) == program


def test_file_features_are_never_not_running(tmp_path, rembg_home):
    nothing_answers = Probe(at=1.0, ollama_tags=None, searxng_up=False)
    files = [n for n in features.NAMES if n not in features.NETWORK]
    s = cfg(tmp_path)
    f = features.evaluate(s, nothing_answers)
    assert {n: f.causes[n] for n in files} == {n: "notInstalled" for n in files}  # missing
    install_all(s, rembg_home)
    f = features.evaluate(s, nothing_answers)
    assert set(f.causes) == {"hostChat", "documents", "webSearch", "tts", "guardClassifier"}  # installed: on
    assert {f.causes[n] for n in ("hostChat", "documents", "webSearch")} == {"notRunning"}
    off = cfg(tmp_path, feature_translation=False, feature_voice=False, feature_images=False, feature_bg_removal=False)
    f = features.evaluate(off, nothing_answers)
    assert {f.causes[n] for n in ("translation", "voice", "voiceKhmer", "images", "bgRemoval")} == {"notInstalled"}


def test_translation(tmp_path, rembg_home):
    s = cfg(tmp_path)
    assert not features.evaluate(s, up()).flags["translation"]  # missing
    put(s.translation_model_dir, "model.bin")
    assert "incomplete" in features.translation_off(s)  # model.bin alone no longer counts
    install_all(s, rembg_home)
    assert features.translation_off(s) is None
    assert (
        features.translation_off(cfg(tmp_path, feature_translation=False)) == "switched off (FEATURE_TRANSLATION=false)"
    )


def test_voice_and_voice_khmer(monkeypatch, tmp_path, rembg_home):
    s = cfg(tmp_path)
    put(features.whisper_en_dir(s), "model.bin")
    assert "incomplete" in features.voice_off(s)
    install_all(s, rembg_home)
    assert features.voice_off(s) is None and features.voice_khmer_off(s) is None
    (s.whisper_km_model_dir / "tokenizer.json").unlink()
    assert "Khmer Whisper model incomplete" in features.voice_khmer_off(s)
    assert features.voice_off(cfg(tmp_path, feature_voice=False)) is not None
    assert features.voice_khmer_off(cfg(tmp_path, feature_voice=False)) == "needs English voice input"
    monkeypatch.setattr(features, "_module", lambda name: name != "faster_whisper")
    assert features.voice_off(s) == "the faster-whisper library is not installed"


def test_background_removal(monkeypatch, tmp_path, rembg_home):
    s = cfg(tmp_path)
    assert "not found" in features.bg_removal_off(s)
    install_all(s, rembg_home)
    assert features.bg_removal_off(s) is None
    assert features.bg_removal_off(cfg(tmp_path, feature_bg_removal=False)) is not None
    assert "not allowed" in features.bg_removal_off(cfg(tmp_path, rembg_model="bria-rmbg"))
    monkeypatch.setattr(features, "_module", lambda name: name != "rembg")
    assert features.bg_removal_off(s) == "the rembg library is not installed"


def test_images(monkeypatch, tmp_path, rembg_home):
    s = cfg(tmp_path)
    assert "FLUX model missing" in features.images_off(s)
    install_all(s, rembg_home)
    assert features.images_off(s) is None
    assert features.images_off(cfg(tmp_path, ai_profile="lite")) is not None
    assert features.images_off(cfg(tmp_path, feature_images=False)) is not None
    assert "not supported" in features.images_off(cfg(tmp_path, image_backend="diffusers"))
    monkeypatch.setattr(features, "_module", lambda name: name != "mflux")
    assert "mflux" in features.images_off(s)


# ---------------------------------------------------------------- one cached probe, refusals check again


async def test_probe_is_cached_and_refreshed(live):
    a = await features.get()
    b = await features.get()
    assert a is b and live["calls"] == 1  # /capabilities and /status share one probe per window
    await features.get(force=True)
    assert live["calls"] == 2
    features._probe = Probe(**{**features._probe.__dict__, "at": time.monotonic() - features.PROBE_TTL_S - 1})
    await features.get()
    assert live["calls"] == 3


async def test_require_checks_again_before_refusing(live):
    live["probe"] = up(ollama_tags=("llama3.2:latest",))
    await features.get()
    live["probe"] = up()  # the model was pulled a moment ago
    await features.require("documents")  # no refusal from the old answer
    assert live["calls"] == 2


@pytest.mark.parametrize(
    ("name", "probe", "message", "reason"),
    [
        ("hostChat", {"ollama_tags": NO_CHAT}, MSG["hostChat"], "notInstalled"),
        ("hostChat", {"ollama_tags": None}, NR["hostChat"], "notRunning"),
        ("documents", {"ollama_tags": NO_EMBED}, MSG["documents"], "notInstalled"),
        ("documents", {"ollama_tags": None}, NR["documents"], "notRunning"),
        ("webSearch", {"ollama_tags": NO_EMBED}, MSG["webSearch"], "notInstalled"),
        ("webSearch", {"ollama_tags": None}, NR["webSearch"], "notRunning"),
        ("webSearch", {"searxng_up": False}, NR["webSearch/searxng"], "notRunning"),
    ],
)
async def test_require_refusals(live, name, probe, message, reason):
    live["probe"] = up(**probe)
    with pytest.raises(ServiceError) as e:
        await features.require(name)
    assert (e.value.code, e.value.status, e.value.message) == ("FEATURE_UNAVAILABLE", 503, message)
    assert e.value.extra == {"retryable": reason == "notRunning", "details": details(name, reason)}


async def test_switched_off_and_file_features_are_refused_as_not_installed(live, tmp_path):
    live["s"] = cfg(
        tmp_path, feature_translation=False, feature_web_search=False, feature_host_chat=False, feature_documents=False
    )
    live["probe"] = up(ollama_tags=None, searxng_up=False)  # even while nothing answers
    (live["s"].whisper_km_model_dir / "model.bin").unlink()  # a cut download
    for name in ("translation", "webSearch", "hostChat", "documents", "voiceKhmer"):
        with pytest.raises(ServiceError) as e:
            await features.require(name)
        assert e.value.message == MSG[name]
        assert e.value.extra == {"retryable": False, "details": details(name)}


@pytest.mark.parametrize("switch", [{"ai_profile": "lite"}, {"feature_host_chat": False}])
async def test_host_chat_switched_off_never_says_start_without_ollama(live, tmp_path, switch):
    """Not ticked in setup (lite profile, or the switch) and Ollama never installed: notInstalled, not ./start.sh."""
    live["s"] = cfg(tmp_path, **switch)
    live["probe"] = up(ollama_tags=None)
    with pytest.raises(ServiceError) as e:
        await features.require("hostChat")
    assert e.value.message == MSG["hostChat"]
    assert e.value.extra == {"retryable": False, "details": details("hostChat")}


async def test_documents_switched_off_refuses_turns_and_uploads_as_not_installed(live, tmp_path):
    from app.api import rag

    live["s"] = cfg(tmp_path, feature_documents=False)
    live["probe"] = up(ollama_tags=None, searxng_up=False)
    for call in (
        lambda: _events(_message(tab="DOCS")),
        lambda: _events(_message(content="Who designed the Independence Monument?", web=True)),
        lambda: rag.rag_ingest({"documentId": "d1", "userId": "u1", "path": "users/u1/docs/a.pdf"}),
    ):
        with pytest.raises(ServiceError) as e:
            await call()
        assert e.value.code == "FEATURE_UNAVAILABLE" and e.value.extra["retryable"] is False
        assert "setup.sh" in e.value.message and "start.sh" not in e.value.message
        assert e.value.extra["details"]["reason"] == "notInstalled"


@pytest.mark.parametrize("name", ["tts", "guardClassifier", "somethingNew"])
def test_refusal_has_a_safe_default(name):
    body = features.refusal(name)
    assert body == {
        "code": "FEATURE_UNAVAILABLE",
        "message": features.FALLBACK_MESSAGE,
        "retryable": False,
        "details": details(name),
    }
    assert features.unavailable(name).status == 503
    odd = features.Features(flags={}, causes={name: "notRunning"})  # a cause without a program: still no KeyError
    assert features.refusal(name, odd)["message"].endswith("is not running. Run ./start.sh in the Lumen folder.")


def test_not_running_messages():
    assert features.not_running_message("hostChat", "Ollama") == NR["hostChat"]
    assert features.not_running_message("documents", "Ollama") == NR["documents"]
    assert features.not_running_message("webSearch", "Ollama") == NR["webSearch"]
    assert features.not_running_message("webSearch", "the search service") == NR["webSearch/searxng"]
    assert all("setup.sh" not in m and m.endswith("Run ./start.sh in the Lumen folder.") for m in NR.values())


def test_messages_name_setup_and_the_choice():
    choices = {
        "hostChat": "Chat with the built-in model",
        "documents": "Documents",
        "webSearch": "Web search",
        "translation": "Khmer translation",
        "voice": "Voice input, English",
        "voiceKhmer": "Voice input, Khmer",
        "bgRemoval": "Background removal",
        "images": "Image generation",
    }
    for name, choice in choices.items():
        assert MSG[name].endswith(f"is not installed on this computer. Run ./setup.sh and tick {choice}.") or MSG[
            name
        ].endswith(f"are not installed on this computer. Run ./setup.sh and tick {choice}.")
        assert "--images" not in MSG[name]
    assert MSG["voiceKhmer"] == (
        "Khmer voice input is not installed on this computer. Run ./setup.sh and tick Voice input, Khmer."
    )


async def test_capabilities_and_status_use_the_shared_flags(live):
    from app.api import system

    live["probe"] = up(
        ollama_tags=("embeddinggemma:latest",), ollama_loaded=({"name": "embeddinggemma", "sizeMb": 600},)
    )
    cap = await system.capabilities()
    assert set(cap["features"]) == set(features.NAMES)
    assert cap["features"]["documents"] is True and cap["features"]["hostChat"] is False
    assert cap["hostChatModels"] == []
    st = await system.status()
    assert st["loadedModels"] == [{"name": "embeddinggemma", "sizeMb": 600}]
    assert live["calls"] == 1  # two endpoints, one probe
    want = {"hostChat": "notInstalled", "tts": "notInstalled", "guardClassifier": "notInstalled"}
    assert cap["featureReasons"] == st["featureReasons"] == want  # one entry per false flag
    features.reset()
    live["probe"] = up(ollama_tags=None, searxng_up=False)
    cap = await system.capabilities()
    assert cap["featureReasons"] == {
        "hostChat": "notRunning",
        "documents": "notRunning",
        "webSearch": "notRunning",
        "tts": "notInstalled",
        "guardClassifier": "notInstalled",
    }
    assert set(cap["featureReasons"]) == {n for n, on in cap["features"].items() if not on}


async def test_health_uses_the_cached_probe(live, monkeypatch):
    from app.api import system

    async def ping():
        return True

    monkeypatch.setattr(system.db, "ping", ping)
    live["probe"] = up(ollama_tags=("llama3.2:latest",))
    assert (await system.health())["ollama"] is True
    assert (await system.health())["ollama"] is True and (await system.capabilities())["features"]
    assert live["calls"] == 1  # three calls, one look at Ollama
    features.reset()
    live["probe"] = up(ollama_tags=None)
    assert (await system.health())["ollama"] is False


async def test_take_probe_never_raises(monkeypatch):
    def broken(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    real = httpx.AsyncClient
    monkeypatch.setattr(features.httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(broken), **kw))
    p = await features.take_probe(Settings(_env_file=None, internal_token=os.environ["INTERNAL_TOKEN"], **BASE))
    assert p.ollama_tags is None and p.searxng_up is False and p.ollama_loaded == ()


# ---------------------------------------------------------------- refusals in the harness


def _profile() -> dict:
    from app import state
    from app.harness.profiles import resolve_profile

    return resolve_profile(state.rules().models, "HOST", "llama3.2", {})


def _message(tab: str = "CHAT", content: str = "What is photosynthesis?", web: bool = False) -> dict:
    return {
        "task": "MESSAGE",
        "user": {"id": "u1", "outputLanguage": "EN", "guardProfile": "STANDARD"},
        "provider": {"kind": "HOST", "profile": _profile()},
        "chat": {"id": "c1", "tab": tab, "documentIds": ["d1"]},
        "input": {"content": content, "webSearch": web},
        "history": [],
    }


async def _events(req: dict) -> list[tuple[str, dict]]:
    from app.harness.prepare import prepare

    return [ev async for ev in prepare(req)]


async def test_document_question_without_embedding_model(live):
    live["probe"] = up(ollama_tags=("llama3.2:latest",))
    with pytest.raises(ServiceError) as e:
        await _events(_message(tab="DOCS"))
    assert e.value.code == "FEATURE_UNAVAILABLE" and e.value.message == MSG["documents"]
    assert e.value.extra["details"] == details("documents")


async def test_document_question_with_ollama_down(live):
    live["probe"] = up(ollama_tags=None)
    with pytest.raises(ServiceError) as e:
        await _events(_message(tab="DOCS"))
    assert (e.value.code, e.value.message) == ("FEATURE_UNAVAILABLE", NR["documents"])
    assert e.value.extra == {"retryable": True, "details": details("documents", "notRunning")}


async def test_model_test_document_case_without_embedding_model(live, rules):
    live["probe"] = up(ollama_tags=("llama3.2:latest",))
    case = next(c for c in rules.suites["core"].cases if c.raw.get("pipeline") == "RAG")
    req = {**_message(), "task": "EVAL_CASE", "taskInput": {"suite": "core", "caseId": case.id}}
    with pytest.raises(ServiceError) as e:
        await _events(req)
    assert e.value.code == "FEATURE_UNAVAILABLE" and e.value.message == MSG["documents"]


async def test_web_turn_without_embedding_model_is_refused_not_no_results(live):
    live["probe"] = up(ollama_tags=("llama3.2:latest",))
    with pytest.raises(ServiceError) as e:
        await _events(_message(web=True))
    assert e.value.code == "FEATURE_UNAVAILABLE" and e.value.message == MSG["webSearch"]


@pytest.mark.parametrize("probe", [{"searxng_up": False}, {"ollama_tags": None}])
async def test_web_turn_with_a_program_down_answers_as_chat(live, probe):
    # Web search is on by default: an installed search whose program is not running is not refused (decision 2,
    # reverses Amendment 1 behaviour change 3). The turn is a chat answer; finalize adds the UNAVAILABLE note.
    live["probe"] = up(**probe)
    events = await _events(_message(content="What is the weather in Phnom Penh today?", web=True))
    name, data = events[-1]
    assert name == "prepared" and data["context"]["pipeline"] == "CHAT"
    assert data["context"]["webOutcome"] == "UNAVAILABLE"
    assert all(d.get("stage") not in ("SEARCHING", "READING") for n, d in events if n == "status")


async def test_search_failing_after_the_check_answers_as_chat(live, monkeypatch):
    from app.web import evidence

    async def stopped(*a, **k):
        raise ServiceError("WEB_UNAVAILABLE", "Web search is unavailable.", 503, {"retryable": True})

    monkeypatch.setattr(evidence, "search_results", stopped)  # SearXNG answered the probe, then stopped
    events = await _events(_message(content="What is the weather in Phnom Penh today?", web=True))
    name, data = events[-1]
    assert name == "prepared" and data["context"]["pipeline"] == "CHAT"
    assert data["context"]["webOutcome"] == "UNAVAILABLE" and data["context"]["sources"] == []


async def test_khmer_question_without_translation_is_marked(live, monkeypatch):
    from app.models import translator

    monkeypatch.setattr(translator, "available", lambda: False)
    events = await _events(_message(content="តើរស្មីសំយោគជាអ្វី?"))
    name, data = events[-1]
    assert name == "prepared" and data["context"]["translationMissing"] is True
    assert all(d.get("stage") != "TRANSLATING_INPUT" for n, d in events if n == "status")


async def test_web_evidence_reports_a_missing_embedding_model(rules, monkeypatch):
    from app.web import evidence

    async def no_model(*a, **k):
        raise features.unavailable("documents")

    monkeypatch.setattr(evidence, "_fetch_page", no_model)
    found = [{"url": "https://example.org/a", "title": "A"}, {"url": "https://example.net/b", "title": "B"}]
    with pytest.raises(ServiceError) as e:
        await evidence.gather("photosynthesis", found, rules)
    assert e.value.code == "FEATURE_UNAVAILABLE"

    async def broken_page(*a, **k):
        raise ValueError("bad page")

    monkeypatch.setattr(evidence, "_fetch_page", broken_page)
    ev = await evidence.gather("photosynthesis", found, rules)
    assert ev.chunks == []  # an unreadable page is still just skipped


@pytest.mark.parametrize(
    ("answer", "code"),
    [
        (lambda req: httpx.Response(404, json={"error": "model 'embeddinggemma' not found"}), "FEATURE_UNAVAILABLE"),
        (lambda req: (_ for _ in ()).throw(httpx.ConnectError("refused", request=req)), "EMBED_FAILED"),
        (lambda req: httpx.Response(500, json={"error": "boom"}), "EMBED_FAILED"),
    ],
)
async def test_embed_errors(monkeypatch, answer, code):
    from app.models import embeddings

    real = httpx.AsyncClient
    monkeypatch.setattr(embeddings.httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(answer), **kw))
    with pytest.raises(ServiceError) as e:
        await embeddings.embed(["hello"])
    assert e.value.code == code
    if code == "FEATURE_UNAVAILABLE":
        assert e.value.message == MSG["documents"]


async def test_ingest_refused_before_parsing(live):
    from app.api import rag

    live["probe"] = up(ollama_tags=())
    with pytest.raises(ServiceError) as e:
        await rag.rag_ingest({"documentId": "d1", "userId": "u1", "path": "users/u1/docs/a.pdf"})
    assert e.value.code == "FEATURE_UNAVAILABLE" and e.value.extra["details"] == details("documents")
    features.reset()
    live["probe"] = up(ollama_tags=None)
    with pytest.raises(ServiceError) as e:
        await rag.rag_ingest({"documentId": "d1", "userId": "u1", "path": "users/u1/docs/a.pdf"})
    assert e.value.message == NR["documents"] and e.value.extra["details"] == details("documents", "notRunning")


# ---------------------------------------------------------------- finalize: Khmer note, host-model suggestion


def _finalize(content: str, output_language: str, context: dict | None = None, kind: str = "HOST", finish="STOP"):
    from app.harness.finalize import finalize

    req = {
        "task": "MESSAGE",
        "attempt": 1,
        "user": {"guardProfile": "STANDARD", "outputLanguage": output_language},
        "provider": {"kind": kind},
        "context": {
            "pipeline": "CHAT",
            "modelInput": "question",
            "outputLanguage": output_language,
            "answerFormat": {},
            "sources": [],
            "tools": [],
            **(context or {}),
        },
        "output": {"content": content, "finishReason": finish},
    }
    return asyncio.run(finalize(req))


@pytest.mark.parametrize("lang", ["KM", "BOTH"])
def test_khmer_answer_without_translation_says_so(monkeypatch, lang):
    from app.models import translator

    monkeypatch.setattr(translator, "available", lambda: False)
    res = _finalize("Plants make food from light.", lang)
    assert res["status"] == "COMPLETED"
    assert res["content"] == f"Plants make food from light.\n\n{features.translation_note('answer')}"
    assert res["originalContent"] is None and res["translations"] == {}
    assert "Run ./setup.sh and tick Khmer translation." in res["content"]


def test_khmer_question_note_and_no_note_when_translated(monkeypatch):
    from app.models import translator

    monkeypatch.setattr(translator, "available", lambda: False)
    res = _finalize("Plants make food from light.", "EN", {"translationMissing": True})
    assert res["content"].endswith(features.translation_note("question"))

    async def fake(text, src, tgt):
        return "រុក្ខជាតិធ្វើអាហារពីពន្លឺ។"

    monkeypatch.setattr(translator, "translate_markdown", fake)
    res = _finalize("Plants make food from light.", "KM")
    assert res["content"] == "រុក្ខជាតិធ្វើអាហារពីពន្លឺ។" and "setup.sh" not in res["content"]


@pytest.mark.parametrize("lang", ["KM", "BOTH"])
def test_installed_translation_that_fails_says_try_again(monkeypatch, lang):
    from app.models import translator

    async def broken(text, src, tgt):
        return None  # installed and switched on, but the model did not load

    monkeypatch.setattr(translator, "available", lambda: True)
    monkeypatch.setattr(translator, "translate_markdown", broken)
    res = _finalize("Plants make food from light.", lang)
    assert res["content"] == f"Plants make food from light.\n\n{features.translation_note('answer_failed')}"
    assert "setup.sh" not in res["content"] and "could not run this time" in res["content"]
    res = _finalize("Plants make food from light.", "EN", {"translationMissing": True})
    assert res["content"].endswith(features.translation_note("question_failed"))
    assert "setup.sh" not in res["content"]


def test_note_never_reaches_the_model_again():
    from app.harness.history import clean_assistant

    for kind in features.TRANSLATION_NOTES:
        assert clean_assistant(f"Plants make food [1].\n\n{features.translation_note(kind)}") == "Plants make food."


def test_title_task_does_not_see_the_note():
    from app.harness.structured import task_text

    answer = f"Plants make food from light.\n\n{features.translation_note('answer')}"
    text = task_text("TITLE", {"conversation": {"user": "photosynthesis?", "assistant": answer}})
    assert text == "CONVERSATION:\nUser: photosynthesis?\nAssistant: Plants make food from light."


@pytest.mark.parametrize("host", [True, False])
def test_switch_to_host_model_uses_the_checked_flag(monkeypatch, tmp_path, host):
    flags = {n: False for n in features.NAMES} | {"hostChat": host}

    async def fake_get(force=False):
        return features.Features(flags=flags)

    monkeypatch.setattr(features, "get", fake_get)
    loop = "The cell is small. " * 40
    res = _finalize(loop, "EN", kind="BROWSER", finish="LOOP_STOP")
    types_ = [x["type"] for x in res["suggestions"]]
    assert ("SWITCH_TO_HOST_MODEL" in types_) is host


# ---------------------------------------------------------------- translation, host chat, images, voice


async def test_translation_switch_really_switches_it_off(monkeypatch, tmp_path, rembg_home):
    from app.models import translator

    s = cfg(tmp_path, feature_translation=False)
    install_all(s, rembg_home)  # the files are there; the switch still wins
    monkeypatch.setattr(translator, "get_settings", lambda: s)
    monkeypatch.setattr(translator, "_engine", lambda: pytest.fail("NLLB must not load"))
    assert translator.available() is False
    assert await translator.translate_sentences(["Hello."], "EN", "KM") is None
    assert not hasattr(translator, "_host_fallback")  # no silent chat-model translation


async def test_translate_endpoint_refuses(monkeypatch):
    from app.api import translate as api

    monkeypatch.setattr(api, "available", lambda: False)
    with pytest.raises(ServiceError) as e:
        await api.translate({"source": "EN", "target": "KM", "text": "Hi"})
    assert e.value.code == "FEATURE_UNAVAILABLE" and e.value.message == MSG["translation"]


async def test_translate_endpoint_load_failure_is_retryable(monkeypatch):
    from app.api import translate as api

    async def broken(text, src, tgt):
        return None

    monkeypatch.setattr(api, "available", lambda: True)
    monkeypatch.setattr(api, "translate_markdown", broken)
    with pytest.raises(ServiceError) as e:
        await api.translate({"source": "EN", "target": "KM", "text": "Hi"})
    assert (e.value.code, e.value.status, e.value.extra) == ("MODEL_UNAVAILABLE", 503, {"retryable": True})
    assert "setup.sh" not in e.value.message


GEN = {
    "target": {"kind": "HOST", "model": "llama3.2"},
    "messages": [{"role": "user", "content": "hi"}],
    "params": {"temperature": 0.2, "topP": 0.9, "maxTokens": 8, "numCtx": 2048, "repeatPenalty": 1.1},
}


async def test_generate_refused_without_host_chat(live, monkeypatch, tmp_path):
    from app.api import harness as api

    for s in (cfg(tmp_path, ai_profile="lite"), cfg(tmp_path, feature_host_chat=False)):
        monkeypatch.setattr(api, "get_settings", lambda s=s: s)
        with pytest.raises(ServiceError) as e:
            await api.generate(GEN)
        assert e.value.code == "FEATURE_UNAVAILABLE" and e.value.message == MSG["hostChat"]
    assert live["calls"] == 0  # switched off: not even a probe
    monkeypatch.setattr(api, "get_settings", lambda: cfg(tmp_path))
    live["probe"] = up(ollama_tags=("embeddinggemma:latest",))
    with pytest.raises(ServiceError) as e:
        await api.generate(GEN)
    assert e.value.code == "FEATURE_UNAVAILABLE"
    assert e.value.extra["details"] == {**details("hostChat"), "model": "llama3.2"}  # the model the turn asked for
    features.reset()
    live["probe"] = up(ollama_tags=None)  # Ollama not answering: refused before streaming, "run ./start.sh"
    with pytest.raises(ServiceError) as e:
        await api.generate(GEN)
    assert (e.value.code, e.value.message) == ("FEATURE_UNAVAILABLE", NR["hostChat"])
    assert e.value.extra == {"retryable": True, "details": details("hostChat", "notRunning")}
    features.reset()
    live["probe"] = up()
    assert (await api.generate(GEN)).status_code == 200  # a failure during the answer keeps MODEL_UNAVAILABLE


async def test_failed_capability_check_is_cached_for_a_while(monkeypatch):
    from app.models import ollama_runtime

    calls: list[str] = []

    class Client:
        async def show(self, model):
            calls.append(model)
            raise RuntimeError("this Ollama has no capabilities in /api/show")

    monkeypatch.setattr(ollama_runtime, "client", lambda: Client())
    monkeypatch.setattr(ollama_runtime, "_can_think", {})
    monkeypatch.setattr(ollama_runtime, "_think_failed", {})
    assert [await ollama_runtime.thinks("mystery") for _ in range(5)] == [False] * 5
    assert calls == ["mystery"]  # one call, not one per turn
    now = time.monotonic()
    monkeypatch.setattr(ollama_runtime.time, "monotonic", lambda: now + ollama_runtime.THINK_RETRY_S + 1)
    assert await ollama_runtime.thinks("mystery") is False
    assert calls == ["mystery", "mystery"]  # asked again after the time limit

    class Answers:
        async def show(self, model):
            calls.append(model)
            return types.SimpleNamespace(capabilities=["completion", "thinking"])

    monkeypatch.setattr(ollama_runtime, "client", lambda: Answers())
    monkeypatch.setattr(ollama_runtime.time, "monotonic", lambda: now + 2 * ollama_runtime.THINK_RETRY_S + 2)
    assert await ollama_runtime.thinks("mystery") is True and await ollama_runtime.thinks("mystery") is True
    assert calls == ["mystery"] * 3 and "mystery" not in ollama_runtime._think_failed  # a success is kept


async def test_missing_host_model_names_setup(monkeypatch):
    from ollama import ResponseError

    from app.models import ollama_runtime

    class Client:
        async def chat(self, **kw):
            raise ResponseError("model 'llama3.2' not found", 404)

    monkeypatch.setattr(ollama_runtime, "client", lambda: Client())
    req = {**GEN, "turnId": "t1", "modelProfile": {"disableThinking": "OLLAMA_THINK_FALSE"}}
    events = [ev async for ev in ollama_runtime.generate(req)]
    assert events == [
        (
            "error",
            {
                "code": "FEATURE_UNAVAILABLE",
                "message": "llama3.2 is not installed on this computer.",  # the model the turn asked for
                "retryable": False,
                "details": {**details("hostChat"), "model": "llama3.2"},
            },
        )
    ]


async def test_background_removal_never_downloads_in_a_request(monkeypatch, tmp_path):
    from app.images import background

    fake = types.ModuleType("rembg")
    fake.new_session = lambda name: pytest.fail("must not download")
    fake.remove = lambda *a, **k: pytest.fail("must not run")
    monkeypatch.setitem(sys.modules, "rembg", fake)
    monkeypatch.setattr(background, "_session", None)
    monkeypatch.setattr(background.features, "rembg_model_file", lambda name: None)
    with pytest.raises(ServiceError) as e:
        background._remove(tmp_path / "in.png", tmp_path / "out.png")
    assert e.value.code == "FEATURE_UNAVAILABLE" and e.value.message == MSG["bgRemoval"]


async def test_remove_background_endpoint_refuses(monkeypatch):
    from app.api import images

    monkeypatch.setattr(images.features, "bg_removal_off", lambda s: "model file missing")
    with pytest.raises(ServiceError) as e:
        await images.images_remove_background({"inputPath": "a.png", "outputPath": "b.png"})
    assert e.value.message == MSG["bgRemoval"]


def test_stt_uses_the_complete_folder_checks(monkeypatch, tmp_path, rembg_home):
    from app.voice import stt

    s = cfg(tmp_path)
    monkeypatch.setattr(stt, "get_settings", lambda: s)
    put(features.whisper_en_dir(s), "model.bin")
    put(s.whisper_km_model_dir, "model.bin")
    assert not stt.available() and not stt.khmer_available()  # model.bin alone no longer counts
    install_all(s, rembg_home)
    assert stt.available() and stt.khmer_available()


def test_auto_voice_does_not_hand_khmer_speech_to_the_english_model(monkeypatch):
    from fastapi.testclient import TestClient

    from app.api import voice
    from app.main import app
    from app.voice import stt

    class Utterances(stt.Utterances):
        def feed(self, pcm: bytes) -> list[str]:  # every chunk is one finished utterance
            self.speech.append(np.frombuffer(pcm, dtype="<i2").astype("float32") / 32768.0)
            self.speaking = True
            return ["final"]

    transcribed: list[str] = []
    monkeypatch.setattr(voice.features, "voice_off", lambda s: None)
    monkeypatch.setattr(stt, "khmer_available", lambda: False)
    monkeypatch.setattr(stt, "Utterances", Utterances)
    monkeypatch.setattr(stt, "_model", lambda kind: None)
    monkeypatch.setattr(stt, "detect", lambda audio: ("km", 0.93))
    monkeypatch.setattr(stt, "transcribe", lambda *a: transcribed.append(a[1]) or ("hello", "en"))
    second = 2 * stt.SR * b"\x10\x00"  # 2 s of quiet PCM
    with TestClient(app).websocket_connect("/voice/stream", headers={"X-Internal-Token": "test-internal-token"}) as ws:
        ws.send_text(json.dumps({"type": "start", "sampleRate": stt.SR, "lang": "AUTO"}))
        assert json.loads(ws.receive_text()) == {"type": "ready"}
        ws.send_bytes(second)
        msg = json.loads(ws.receive_text())
        assert msg == {
            "type": "error",
            "code": "FEATURE_UNAVAILABLE",
            "message": MSG["voiceKhmer"],
            "details": details("voiceKhmer"),
        }
        monkeypatch.setattr(stt, "detect", lambda audio: ("en", 0.99))
        ws.send_bytes(second)  # the next utterance is detected again: English works
        assert json.loads(ws.receive_text())["type"] == "final"
        ws.send_text(json.dumps({"type": "stop"}))
    assert transcribed == ["EN"]  # the Khmer utterance never reached the English model


def test_khmer_voice_requested_but_not_installed(monkeypatch):
    from fastapi.testclient import TestClient

    from app.api import voice
    from app.main import app
    from app.voice import stt

    monkeypatch.setattr(voice.features, "voice_off", lambda s: None)
    monkeypatch.setattr(stt, "khmer_available", lambda: False)
    with TestClient(app).websocket_connect("/voice/stream", headers={"X-Internal-Token": "test-internal-token"}) as ws:
        ws.send_text(json.dumps({"type": "start", "sampleRate": stt.SR, "lang": "KM"}))
        assert json.loads(ws.receive_text()) == {
            "type": "error",
            "code": "FEATURE_UNAVAILABLE",
            "message": MSG["voiceKhmer"],
            "details": details("voiceKhmer"),
        }


def test_voice_not_installed_frame_names_the_feature(monkeypatch):
    from fastapi.testclient import TestClient

    from app.api import voice
    from app.main import app

    monkeypatch.setattr(voice.features, "voice_off", lambda s: "English Whisper model missing")
    with TestClient(app).websocket_connect("/voice/stream", headers={"X-Internal-Token": "test-internal-token"}) as ws:
        assert json.loads(ws.receive_text()) == {
            "type": "error",
            "code": "FEATURE_UNAVAILABLE",
            "message": MSG["voice"],
            "details": details("voice"),
        }


async def test_sse_error_event_carries_the_feature():
    from app.api.harness import _sse

    async def refused():
        raise features.unavailable("documents")
        yield  # an async generator

    async def other():
        raise ServiceError(
            "EMBED_FAILED", "The embedding model is not available. Is Ollama running?", 503, {"retryable": True}
        )
        yield

    async def body(gen) -> dict:
        resp = _sse(gen())
        async for item in resp.body_iterator:
            return json.loads(item["data"])
        return {}

    assert await body(refused) == {
        "code": "FEATURE_UNAVAILABLE",
        "message": MSG["documents"],
        "retryable": False,
        "details": details("documents"),
    }
    down = features.evaluate(cfg(Path("/nonexistent")), up(ollama_tags=None))

    async def not_running():
        raise features.unavailable("documents", down)
        yield

    assert await body(not_running) == {
        "code": "FEATURE_UNAVAILABLE",
        "message": NR["documents"],
        "retryable": True,
        "details": details("documents", "notRunning"),
    }
    assert "details" not in await body(other)  # other errors keep {code, message, retryable}


# ---------------------------------------------------------------- startup


def test_startup_without_anything_logs_each_off_feature_and_skips_warm_up(monkeypatch, caplog, tmp_path):
    from fastapi.testclient import TestClient

    from app import db, main
    from app.evals import fixtures
    from app.models import ollama_runtime

    async def nothing(*a, **k):
        return None

    async def down(_s):
        return Probe(at=time.monotonic(), ollama_tags=None, searxng_up=False)

    started: list[str] = []

    async def warm():
        started.append("chat")

    async def corpus():
        started.append("fixtures")

    monkeypatch.setattr(features, "get_settings", lambda: cfg(tmp_path, ai_profile="lite"))
    monkeypatch.setattr(features, "take_probe", down)
    monkeypatch.setattr(db, "open_pool", nothing)
    monkeypatch.setattr(db, "close_pool", nothing)
    monkeypatch.setattr(main, "_purge_web_cache", nothing)
    monkeypatch.setattr(ollama_runtime, "warm_up", warm)
    monkeypatch.setattr(fixtures, "warm_up", corpus)
    with caplog.at_level(logging.INFO, logger="lumen.features"), TestClient(main.app):
        pass
    assert started == []  # no chat model is loaded with AI_PROFILE=lite, no corpus without the embedding model
    lines = [r.getMessage() for r in caplog.records if r.name == "lumen.features"]
    assert "Feature hostChat is off (notInstalled): switched off (AI_PROFILE=lite or FEATURE_HOST_CHAT=false)" in lines
    assert any(line.startswith("Feature documents is off (notRunning): Ollama is not reachable") for line in lines)
    assert all(r.exc_info is None for r in caplog.records if r.name == "lumen.features")
    assert len(lines) == sum(1 for n in features.NAMES)  # one line per off feature (all off here)


# ---------------------------------------------------------------- download_models.py


def _script():
    path = Path(__file__).resolve().parent.parent / "scripts" / "download_models.py"
    spec = importlib.util.spec_from_file_location("download_models", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_check_reports_every_piece(monkeypatch, tmp_path, rembg_home, capsys):
    dm = _script()
    s = cfg(tmp_path)
    assert [line.split("\t")[:3] for line in dm.check_lines(s)] == [
        ["voice-en", "missing", "0"],
        ["voice-km", "missing", "0"],
        ["translation", "missing", "0"],
        ["background", "missing", "0"],
        ["images", "missing", "0"],
    ]
    install_all(s, rembg_home)
    (s.whisper_km_model_dir / "config.json").unlink()
    put(s.translation_model_dir, "model.bin", size=3 * 1_048_576)
    lines = dm.check_lines(s)
    rows = {line.split("\t")[0]: line.split("\t") for line in lines}
    assert all(len(line.split("\t")) == 4 for line in lines)
    assert rows["voice-en"][1] == "installed" and rows["voice-km"][1] == "incomplete"
    assert rows["translation"][1:3] == ["installed", "3"]
    assert rows["background"][1:] == [
        "installed",
        "1",
        str(rembg_home / "models/isnet-general-use/isnet-general-use.onnx"),
    ]
    assert rows["images"][1] == "installed" and rows["images"][3] == str(s.image_model_dir)

    monkeypatch.setattr(dm, "settings", lambda: s)
    assert dm.main(["--check"]) == 0
    assert capsys.readouterr().out.splitlines() == lines
    with pytest.raises(SystemExit):
        dm.main(["--check", "--voice"])


def test_pieces_are_independent(monkeypatch, capsys):
    dm = _script()

    def boom():
        raise dm.PieceFailed("no network")

    assert dm.run([("voice-en", boom), ("background", lambda: "already installed (x)")]) == 1
    assert capsys.readouterr().out.splitlines() == ["voice-en: FAILED: no network", "background: already installed (x)"]
    assert dm.run([("images", lambda: "installed (y)")]) == 0


def test_voice_means_both_pieces(monkeypatch, tmp_path):
    dm = _script()
    ran: list[str] = []
    monkeypatch.setattr(dm, "settings", lambda: cfg(tmp_path))
    monkeypatch.setattr(dm, "voice_en", lambda s: ran.append("en") or "ok")
    monkeypatch.setattr(dm, "voice_km", lambda s: ran.append("km") or "ok")
    assert dm.main(["--voice"]) == 0 and ran == ["en", "km"]
    ran.clear()
    assert dm.main(["--voice-km"]) == 0 and ran == ["km"]


def test_installed_piece_is_not_downloaded_again_but_incomplete_is(monkeypatch, tmp_path, rembg_home):
    dm = _script()
    s = cfg(tmp_path)
    install_all(s, rembg_home)
    assert dm.voice_en(s).startswith("already installed")
    assert dm.translation(s).startswith("already installed")
    assert dm.background(s).startswith("already installed")
    assert dm.images(s).startswith("already installed")
    (s.image_model_dir / "vae" / "0.safetensors").unlink()
    hub = types.ModuleType("huggingface_hub")
    calls: list[str] = []
    hub.snapshot_download = lambda repo, local_dir: calls.append(repo) or put(Path(local_dir) / "vae", "0.safetensors")
    monkeypatch.setitem(sys.modules, "huggingface_hub", hub)
    assert dm.images(s).startswith("installed")
    assert calls == [dm.IMAGE_REPO]


@pytest.mark.parametrize("complete_old_copy", [True, False])
def test_background_download_moves_a_cut_short_file_aside(monkeypatch, tmp_path, rembg_home, complete_old_copy):
    dm = _script()
    s = cfg(tmp_path)
    name = "isnet-general-use"
    stub = rembg_home / "models" / name / f"{name}.onnx"
    put(stub.parent, stub.name, size=100)
    legacy = tmp_path / "xdg" / ".u2net" / f"{name}.onnx"
    if complete_old_copy:
        put(legacy.parent, legacy.name, size=features.REMBG_MIN_BYTES)
    assert dm.state("background", s) == (features.INCOMPLETE, stub)
    fake = types.ModuleType("rembg")
    calls: list[str] = []

    def new_session(n):  # like rembg: loads the first file that exists, downloads only when none does
        calls.append(n)
        if features.rembg_first_existing(n) is None:
            put(stub.parent, stub.name, size=features.REMBG_MIN_BYTES)

    fake.new_session = new_session
    monkeypatch.setitem(sys.modules, "rembg", fake)
    result = dm.background(s)
    assert (stub.parent / f"{name}.onnx.incomplete").stat().st_size == 100  # kept, not deleted
    if complete_old_copy:
        assert result == f"already installed ({legacy})" and calls == []
    else:
        assert result == f"installed ({stub})" and calls == [name]
    assert dm.state("background", s)[0] == features.INSTALLED


@pytest.mark.parametrize("failure", ["error", "ctrl-c"])
def test_conversion_cleans_up(monkeypatch, tmp_path, failure):
    import subprocess
    import tempfile

    dm = _script()
    s = cfg(tmp_path)
    temp = tmp_path / "tmp"
    temp.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(temp))
    monkeypatch.setattr(dm, "_uv", lambda: "uv")
    monkeypatch.setattr(dm, "_free_gb", lambda p: 100.0)

    def run(cmd, **kw):
        if "--output_dir" in cmd:
            out = Path(cmd[cmd.index("--output_dir") + 1])
            put(out, "model.bin")  # half a conversion
            if failure == "ctrl-c":
                raise KeyboardInterrupt
            raise subprocess.CalledProcessError(1, cmd)
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(dm.subprocess, "run", run)
    if failure == "ctrl-c":
        with pytest.raises(KeyboardInterrupt):
            dm.voice_km(s)
    else:
        with pytest.raises(dm.PieceFailed, match="ct2-transformers-converter failed"):
            dm.voice_km(s)
    assert list(temp.iterdir()) == []  # temporary venv + download folder removed
    assert not s.whisper_km_model_dir.exists()
    assert not (s.whisper_km_model_dir.parent / f".{s.whisper_km_model_dir.name}.partial").exists()


def test_conversion_checks_free_space_first(monkeypatch, tmp_path):
    dm = _script()
    monkeypatch.setattr(dm, "_uv", lambda: "uv")
    monkeypatch.setattr(dm, "_free_gb", lambda p: 2.0)
    monkeypatch.setattr(dm.subprocess, "run", lambda *a, **k: pytest.fail("must not start"))
    with pytest.raises(dm.PieceFailed, match="needs 6 GB free"):
        dm.translation(cfg(tmp_path))
