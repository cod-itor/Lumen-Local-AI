# ruff: noqa: F811 — the fixtures imported from test_features are used as parameters
"""Every installed Ollama chat model can be the HOST model (owner 2026-12-02: "there are a couple of models on my
laptop … why can I only use one"). Fakes only: no Ollama, no network."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from app import features
from app.errors import ServiceError
from app.models import host_models
from tests.test_features import isolated, live, rembg_home, up  # noqa: F401

SHOW = {
    "llama3.2:latest": {"capabilities": ["completion", "tools"], "model_info": {"llama.context_length": 131072}},
    "embeddinggemma:latest": {"capabilities": ["embedding"], "model_info": {"gemma3.context_length": 2048}},
    "qwen3.5:9b": {"capabilities": ["completion", "thinking"], "model_info": {"qwen35.context_length": 262144}},
    "mystery:1b": {"capabilities": ["completion", "thinking"], "model_info": {"x.context_length": 32768}},
    "tiny:1b": {"capabilities": ["completion"], "model_info": {"x.context_length": 2048}},
    "aardvark:2b": {"capabilities": ["completion"], "model_info": {}},
}
TAGS = tuple(SHOW)
REAL_LOADED = host_models.loaded  # taken at import, before conftest's stub


@pytest.fixture
def show(monkeypatch):
    asked: list[str] = []

    async def fake(model: str):
        asked.append(model)
        return SHOW.get(model)

    monkeypatch.setattr(host_models, "_show", fake)
    return asked


async def test_every_chat_model_default_first(live, show):
    live["probe"] = up(ollama_tags=TAGS)
    got = await host_models.chat_models()
    assert got == ["llama3.2", "aardvark:2b", "mystery:1b", "qwen3.5:9b", "tiny:1b"]  # the default as named in .env
    assert "embeddinggemma:latest" not in got  # embedding only


async def test_the_list_is_cached_until_the_tags_change(live, show):
    live["probe"] = up(ollama_tags=TAGS)
    await host_models.chat_models()
    n = len(show)
    await host_models.chat_models()
    assert len(show) == n  # no second /api/show round within 30 s
    features.reset()
    live["probe"] = up(ollama_tags=(*TAGS, "new:3b"))  # pulled a moment ago
    SHOW["new:3b"] = {"capabilities": ["completion"], "model_info": {}}
    try:
        assert "new:3b" in await host_models.chat_models()
    finally:
        del SHOW["new:3b"]


async def test_no_models_when_off_or_ollama_down(live, show):
    live["probe"] = up(ollama_tags=None)
    assert await host_models.chat_models() == []
    features.reset()
    live["s"] = live["s"].model_copy(update={"feature_host_chat": False})
    live["probe"] = up(ollama_tags=TAGS)
    assert await host_models.chat_models() == []


async def test_capabilities_lists_them(live, show):
    from app.api import system

    live["probe"] = up(ollama_tags=TAGS)
    cap = await system.capabilities()
    assert cap["hostChatModels"][0] == "llama3.2" and "qwen3.5:9b" in cap["hostChatModels"]
    assert cap["defaultChatModel"] == "llama3.2"


async def test_an_old_ollama_without_capabilities(live, monkeypatch):
    async def old(model: str):
        return {"model_info": {}} if model != "gone" else None

    monkeypatch.setattr(host_models, "_show", old)
    live["probe"] = up(ollama_tags=("llama3.2:latest", "gone"))
    assert await host_models.chat_models() == ["llama3.2"]


# ---------------------------------------------------------------- the profile of one model


async def _profile(model: str, **overrides):
    from app.api.models import ProfileRequest, profile

    return await profile(ProfileRequest(kind="HOST", model=model, overrides=overrides))


async def test_profile_of_a_known_family(show):
    p = await _profile("llama3.2:latest")
    assert p["family"] == "llama3.2" and p["contextWindow"] == 8192  # models.yaml's window (shorter than 131072)
    q = await _profile("qwen3.5:9b")
    assert q["disableThinking"] == "OLLAMA_THINK_FALSE"  # the family already says how


async def test_profile_of_an_unknown_model(show):
    p = await _profile("mystery:1b")
    assert p["family"] == "default" and p["contextWindow"] == 8192  # its own 32768, at most 8192
    assert p["thinking"] == "FIELD" and p["disableThinking"] == "OLLAMA_THINK_FALSE"
    assert p["khmerNative"] is False
    t = await _profile("tiny:1b")
    assert t["contextWindow"] == 2048 and t["disableThinking"] == "NONE"
    assert (await _profile("tiny:1b", contextWindow=4096))["contextWindow"] == 4096  # the request's override wins


async def test_profile_without_ollama_is_the_yaml_profile():
    assert (await _profile("mystery:1b"))["contextWindow"] == 4096  # models.yaml defaults


async def test_browser_profile_does_not_ask_ollama(show):
    from app.api.models import ProfileRequest, profile

    await profile(ProfileRequest(kind="BROWSER", model="Llama-3.2-3B-Instruct-q4f16_1-MLC"))
    assert show == []


# ---------------------------------------------------------------- a HOST turn runs its own model


async def test_a_model_that_is_not_installed(live):
    live["probe"] = up(ollama_tags=TAGS)
    await host_models.require("qwen3.5:9b")
    await host_models.require("llama3.2")  # ":latest" is the same model
    with pytest.raises(ServiceError) as e:
        await host_models.require("gemma4:e2b")
    err = e.value
    assert err.code == "FEATURE_UNAVAILABLE" and err.status == 503
    assert err.message == "gemma4:e2b is not installed on this computer."
    assert err.extra["details"] == {"feature": "hostChat", "reason": "notInstalled", "model": "gemma4:e2b"}


async def test_require_looks_again_before_refusing(live):
    live["probe"] = up(ollama_tags=("llama3.2:latest",))
    await host_models.require("llama3.2")
    live["probe"] = up(ollama_tags=("llama3.2:latest", "qwen3.5:9b"))  # pulled a moment ago
    await host_models.require("qwen3.5:9b")
    assert live["calls"] == 2


async def test_ollama_down_is_not_running(live):
    live["probe"] = up(ollama_tags=None)
    with pytest.raises(ServiceError) as e:
        await host_models.require("llama3.2")
    assert e.value.extra["details"]["reason"] == "notRunning"


async def test_switched_off(live):
    live["s"] = live["s"].model_copy(update={"feature_host_chat": False})
    with pytest.raises(ServiceError) as e:
        await host_models.require("llama3.2")
    assert e.value.extra["details"] == {"feature": "hostChat", "reason": "notInstalled"}


async def _generate(monkeypatch, model: str, in_memory: bool) -> list:
    from app.models import ollama_runtime

    seen: dict = {}

    class Client:
        async def chat(self, **kw):
            seen["model"] = kw["model"]

            async def stream():
                yield SimpleNamespace(message=SimpleNamespace(content="Hi."), done=True, done_reason="stop")

            return stream()

    async def loaded(m: str) -> bool:
        return in_memory

    monkeypatch.setattr(ollama_runtime, "client", lambda: Client())
    monkeypatch.setattr(host_models, "loaded", loaded)
    req = {
        "turnId": f"t-{model}",
        "target": {"kind": "HOST", "model": model},
        "messages": [{"role": "user", "content": "hi"}],
        "params": {"temperature": 0.2, "topP": 0.9, "maxTokens": 64, "numCtx": 2048, "repeatPenalty": 1.1},
        "modelProfile": {"disableThinking": "OLLAMA_THINK_FALSE"},
    }
    events = [ev async for ev in ollama_runtime.generate(req)]
    assert seen["model"] == model
    return events


async def test_loading_status_before_the_first_token(monkeypatch):
    events = await _generate(monkeypatch, "qwen3.5:9b", in_memory=False)
    names = [n for n, _ in events]
    assert names.index("status") < names.index("token")
    assert events[names.index("status")][1] == {"stage": "LOADING_MODEL", "detail": "qwen3.5:9b"}
    assert next(d for n, d in events if n == "done")["stats"]["model"] == "qwen3.5:9b"


async def test_no_loading_status_when_in_memory(monkeypatch):
    events = await _generate(monkeypatch, "llama3.2", in_memory=True)
    assert "status" not in [n for n, _ in events]


async def test_loaded_reads_ollama_ps(monkeypatch):
    async def ps():
        return [{"name": "qwen3.5:9b", "model": "qwen3.5:9b"}, {"name": "llama3.2:latest"}]

    monkeypatch.setattr(host_models, "_ps", ps)
    assert await REAL_LOADED("llama3.2") and await REAL_LOADED("qwen3.5:9b")
    assert not await REAL_LOADED("tiny:1b")

    async def down():
        return None

    monkeypatch.setattr(host_models, "_ps", down)
    assert await REAL_LOADED("tiny:1b")  # Ollama not answering /api/ps: no status, the turn goes on


async def test_host_chat_is_on_with_any_chat_model(live, show):
    live["probe"] = up(ollama_tags=("qwen3.5:9b", "embeddinggemma:latest"))  # the default llama3.2 removed
    f = await features.get()
    assert f.flags["hostChat"] is True and "hostChat" not in f.causes
    assert await host_models.chat_models() == ["qwen3.5:9b"]
    features.reset()
    live["probe"] = up(ollama_tags=("embeddinggemma:latest",))  # nothing that can chat
    f = await features.get()
    assert f.flags["hostChat"] is False and f.causes["hostChat"] == "notInstalled"
