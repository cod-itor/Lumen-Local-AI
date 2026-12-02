"""Feature flags (AI_SERVICE.md §1): the one source of truth for /capabilities, /status, the startup log and every
feature refusal. A flag is true only when the feature would work right now.

Every flag that is false has a reason (shared rules, Amendment 1): `notRunning` when the feature is not switched off
and the program it needs does not answer right now (Ollama for hostChat, documents and webSearch; SearXNG for
webSearch; with Ollama down nobody can tell whether a model is installed, so that is notRunning too), otherwise
`notInstalled` (switched off, files missing or incomplete, model not in Ollama's list while Ollama answers, a library
or machine that cannot run it). A refusal is FEATURE_UNAVAILABLE for both, with `details: {feature, reason}`.

File checks are cheap and run when asked. The network checks (Ollama's model list and loaded models, SearXNG) are
cached for PROBE_TTL_S, so /capabilities and /status make at most one short probe per window. A refusal always
checks again first, so a model pulled a moment ago is never refused from an old answer.

`scripts/download_models.py --check` uses the same folder checks, so "installed" means the same thing there.
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import logging
import os
import time
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path

import httpx

from app.config import Settings, get_settings
from app.errors import ServiceError

log = logging.getLogger("lumen.features")

NAMES = (
    "hostChat",
    "documents",
    "images",
    "bgRemoval",
    "voice",
    "voiceKhmer",
    "tts",
    "translation",
    "webSearch",
    "guardClassifier",
)
NETWORK = frozenset({"hostChat", "documents", "webSearch"})  # flags that depend on Ollama or SearXNG answering

PROBE_TTL_S = 10.0
OLLAMA_TIMEOUT_S = 2.0
SEARXNG_TIMEOUT_S = 1.5

NOT_INSTALLED, NOT_RUNNING = "notInstalled", "notRunning"
START_HINT = "Run ./start.sh in the Lumen folder."
OLLAMA, SEARCH_SERVICE = "Ollama", "the search service"  # the programs named in a notRunning message

# Exact user-facing texts (the backend and the frontend show them as they are; keep them stable).
TITLES = {"hostChat": "Chat with the built-in model", "documents": "Documents", "webSearch": "Web search"}
MESSAGES = {
    "hostChat": "Chat with the built-in model is not installed on this computer. "
    "Run ./setup.sh and tick Chat with the built-in model.",
    "documents": "Documents are not installed on this computer. Run ./setup.sh and tick Documents.",
    "webSearch": "Web search is not installed on this computer. Run ./setup.sh and tick Web search.",
    "translation": "Khmer translation is not installed on this computer. Run ./setup.sh and tick Khmer translation.",
    "voice": "Voice input is not installed on this computer. Run ./setup.sh and tick Voice input, English.",
    "voiceKhmer": "Khmer voice input is not installed on this computer. Run ./setup.sh and tick Voice input, Khmer.",
    "bgRemoval": "Background removal is not installed on this computer. Run ./setup.sh and tick Background removal.",
    "images": "Image generation is not installed on this computer. Run ./setup.sh and tick Image generation.",
}


# A flag with no setup.sh choice (tts, guardClassifier) or any other name: a refusal must never become a 500.
FALLBACK_MESSAGE = "This feature is not available on this computer."


def not_running_message(name: str, program: str) -> str:
    """Shared rules, Amendment 1: the feature is installed, the program it needs is not answering."""
    return (
        f"{TITLES.get(name, 'This feature')} cannot be used right now because {program} is not running. " + START_HINT
    )


# Added at the end of a MESSAGE answer when Khmer was wanted but translation is off or not installed: "answer" when
# the answer should have been Khmer (setting KM/BOTH, a Khmer question, "answer in Khmer"), "question" when only the
# Khmer question could not be translated for the model. EN and KM, both shown. The Khmer wording needs a native
# speaker's check.
TRANSLATION_NOTES = {
    "answer": (
        "Khmer translation is not installed on this computer, so this answer is in English. "
        "Run ./setup.sh and tick Khmer translation.",
        "ការបកប្រែភាសាខ្មែរមិនទាន់បានដំឡើងនៅលើកុំព្យូទ័រនេះទេ ដូច្នេះចម្លើយនេះជាភាសាអង់គ្លេស។ "
        "សូមដំណើរការ ./setup.sh ហើយជ្រើសរើស Khmer translation។",
    ),
    "question": (
        "Khmer translation is not installed on this computer, so your question was not translated to English first "
        "and this answer may be less accurate. Run ./setup.sh and tick Khmer translation.",
        "ការបកប្រែភាសាខ្មែរមិនទាន់បានដំឡើងនៅលើកុំព្យូទ័រនេះទេ ដូច្នេះសំណួររបស់អ្នកមិនត្រូវបានបកប្រែជាភាសាអង់គ្លេសជាមុនទេ "
        "ហើយចម្លើយនេះអាចមិនសូវត្រឹមត្រូវ។ សូមដំណើរការ ./setup.sh ហើយជ្រើសរើស Khmer translation។",
    ),
    # Installed and switched on, but the model failed this time (load error, crash): nothing to install, try again.
    "answer_failed": (
        "Khmer translation could not run this time, so this answer is in English. Try again in a minute.",
        "ការបកប្រែភាសាខ្មែរមិនអាចដំណើរការបាននៅពេលនេះទេ ដូច្នេះចម្លើយនេះជាភាសាអង់គ្លេស។ សូមព្យាយាមម្តងទៀតក្នុងរយៈពេលមួយនាទី។",
    ),
    "question_failed": (
        "Khmer translation could not run this time, so your question was not translated to English first "
        "and this answer may be less accurate. Try again in a minute.",
        "ការបកប្រែភាសាខ្មែរមិនអាចដំណើរការបាននៅពេលនេះទេ ដូច្នេះសំណួររបស់អ្នកមិនត្រូវបានបកប្រែជាភាសាអង់គ្លេសជាមុនទេ "
        "ហើយចម្លើយនេះអាចមិនសូវត្រឹមត្រូវ។ សូមព្យាយាមម្តងទៀតក្នុងរយៈពេលមួយនាទី។",
    ),
}


def translation_note(kind: str) -> str:
    """The note as Markdown: the English line, then the Khmer line, each in italics."""
    en, km = TRANSLATION_NOTES[kind]
    return f"_{en}_\n\n_{km}_"


# Added at the end of a chat answer when the turn asked for web search but answered without sources
# (context.webOutcome). EN and KM, both shown; the Khmer wording needs a native speaker's check.
WEB_NOTES = {
    "NO_RESULTS": (
        "No web sources were found for this answer, so it comes from the model's own knowledge and may be out of date.",
        "រកមិនឃើញប្រភពពីគេហទំព័រសម្រាប់ចម្លើយនេះទេ ដូច្នេះចម្លើយនេះមកពីចំណេះដឹងផ្ទាល់របស់ម៉ូដែល ហើយអាចហួសសម័យ។",
    ),
    "UNAVAILABLE": (
        "Web search could not be used right now, so this answer comes from the model's own knowledge. "
        "Run ./start.sh in the Lumen folder to bring web search back.",
        "មិនអាចប្រើការស្វែងរកលើអ៊ីនធឺណិតបាននៅពេលនេះទេ ដូច្នេះចម្លើយនេះមកពីចំណេះដឹងផ្ទាល់របស់ម៉ូដែល។ "
        "សូមដំណើរការ ./start.sh នៅក្នុងថត Lumen ដើម្បីបើកការស្វែងរកលើអ៊ីនធឺណិតឡើងវិញ។",
    ),
    # SearXNG answered, but its search engines refused (suspended after a CAPTCHA or too many requests, timing out).
    "ENGINES_REFUSING": (
        "The search engines are temporarily refusing requests, so this answer comes from the model's own knowledge "
        "and may be out of date. Try again in a few minutes.",
        "ម៉ាស៊ីនស្វែងរកកំពុងបដិសេធសំណើជាបណ្តោះអាសន្ន ដូច្នេះចម្លើយនេះមកពីចំណេះដឹងផ្ទាល់របស់ម៉ូដែល "
        "ហើយអាចហួសសម័យ។ សូមព្យាយាមម្តងទៀតក្នុងរយៈពេលពីរបីនាទីទៀត។",
    ),
}


def web_note(outcome: str | None) -> str | None:
    """The note for a web outcome that answered without sources (NO_RESULTS, UNAVAILABLE), else None."""
    if outcome not in WEB_NOTES:
        return None
    en, km = WEB_NOTES[outcome]
    return f"_{en}_\n\n_{km}_"


def strip_translation_notes(text: str) -> str:
    """History sent to a model never carries a note (translation or web; it is for the reader, not the answer)."""
    for kind in TRANSLATION_NOTES:
        text = text.replace(translation_note(kind), "")
    for outcome in WEB_NOTES:
        text = text.replace(web_note(outcome) or "", "")
    from app import state
    from app.web.trust import strip_reader_lines

    if state._rules is not None:  # the web trust and freshness lines (rules/harness.yaml → web)
        from app.harness.disagree import strip as strip_disagree
        from app.harness.measure import strip as strip_measure

        text = strip_measure(strip_disagree(strip_reader_lines(text, state._rules), state._rules), state._rules)
    return text


# ---------------------------------------------------------------- model folders (also used by download_models.py)

Need = str | tuple[str, ...]  # one file name, or a tuple of names of which one must exist

NLLB_FILES: tuple[Need, ...] = (
    "model.bin",
    "sentencepiece.bpe.model",
    ("shared_vocabulary.json", "shared_vocabulary.txt"),
)
WHISPER_EN_FILES: tuple[Need, ...] = (
    "model.bin",
    "config.json",
    "tokenizer.json",
    ("vocabulary.txt", "vocabulary.json"),
)
WHISPER_KM_FILES: tuple[Need, ...] = (
    "model.bin",
    "config.json",
    "tokenizer.json",
    ("vocabulary.json", "vocabulary.txt"),
)
FLUX_WEIGHTS = ("transformer", "text_encoder", "vae")
FLUX_TOKENIZER = Path("tokenizer") / "tokenizer.json"
REMBG_ALLOWED = frozenset({"isnet-general-use", "birefnet-general"})  # Apache-2.0 only, never bria-rmbg
REMBG_MIN_BYTES = 1_000_000

INSTALLED, MISSING, INCOMPLETE = "installed", "missing", "incomplete"


def _file_ok(p: Path) -> bool:
    try:
        return p.is_file() and p.stat().st_size > 0
    except OSError:
        return False


def _has_any(d: Path) -> bool:
    try:
        return d.is_dir() and any(d.iterdir())
    except OSError:
        return False


def folder_state(d: Path, need: Sequence[Need]) -> str:
    """installed (every needed file there and not empty) / missing (no folder or empty folder) / incomplete."""
    if not _has_any(d):
        return MISSING
    for item in need:
        names = (item,) if isinstance(item, str) else item
        if not any(_file_ok(d / n) for n in names):
            return INCOMPLETE
    return INSTALLED


def _weights_ok(d: Path) -> bool:
    """Every shard named by the index is there; without an index, at least one weights file."""
    index = d / "model.safetensors.index.json"
    if index.is_file():
        try:
            shards = set(json.loads(index.read_text(encoding="utf-8"))["weight_map"].values())
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            return False
        return bool(shards) and all(_file_ok(d / str(n)) for n in shards)
    try:
        return any(_file_ok(f) for f in d.glob("*.safetensors"))
    except OSError:
        return False


def flux_state(d: Path) -> str:
    """The prebuilt mflux FLUX.2 klein folder: transformer, text encoder and VAE weights complete, plus the tokenizer
    (mflux loads all four)."""
    if not _has_any(d):
        return MISSING
    if all(_weights_ok(d / part) for part in FLUX_WEIGHTS) and _file_ok(d / FLUX_TOKENIZER):
        return INSTALLED
    return INCOMPLETE


def whisper_en_dir(s: Settings) -> Path:
    return s.models_dir / f"faster-whisper-{s.whisper_en_model}"


def rembg_candidates(name: str) -> list[Path]:
    """Where rembg 2.0.85 looks for an already downloaded model, in its own order: `<home>/models/<name>/` first,
    then the old flat `~/.u2net`. Same environment variables as rembg (U2NET_HOME wins, then REMBG_HOME, then
    XDG_DATA_HOME)."""
    legacy = os.path.expanduser(os.getenv("U2NET_HOME", os.path.join(os.getenv("XDG_DATA_HOME", "~"), ".u2net")))
    if os.getenv("U2NET_HOME"):
        home = legacy
    else:
        xdg = os.getenv("XDG_DATA_HOME")
        home = os.path.expanduser(os.getenv("REMBG_HOME", os.path.join(xdg, "rembg") if xdg else "~/.rembg"))
    fname = f"{name}.onnx"
    return [Path(home) / "models" / name / fname, Path(legacy) / fname]


def rembg_first_existing(name: str) -> Path | None:
    """The file rembg would load: the first candidate that exists, whatever its size (rembg checks only that)."""
    for p in rembg_candidates(name):
        try:
            if p.exists():
                return p
        except OSError:
            continue
    return None


def rembg_model_file(name: str) -> Path | None:
    """The complete model file rembg will load, or None. A cut-short file in the first location makes this None
    even when a complete copy sits in the second one, because rembg loads the cut-short file."""
    p = rembg_first_existing(name)
    try:
        return p if p is not None and p.is_file() and p.stat().st_size >= REMBG_MIN_BYTES else None
    except OSError:
        return None


def _module(name: str) -> bool:
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):
        return False


def _switch(override: bool | None, default: bool) -> bool:
    return default if override is None else override


# ---------------------------------------------------------------- local features: None = on, else why it is off


def translation_off(s: Settings) -> str | None:
    if not _switch(s.feature_translation, True):
        return "switched off (FEATURE_TRANSLATION=false)"
    st = folder_state(s.translation_model_dir, NLLB_FILES)
    return None if st == INSTALLED else f"NLLB model {st} in {s.translation_model_dir}"


def voice_off(s: Settings) -> str | None:
    if not _switch(s.feature_voice, True):
        return "switched off (FEATURE_VOICE=false)"
    if not _module("faster_whisper"):
        return "the faster-whisper library is not installed"
    d = whisper_en_dir(s)
    st = folder_state(d, WHISPER_EN_FILES)
    return None if st == INSTALLED else f"English Whisper model {st} in {d}"


def voice_khmer_off(s: Settings) -> str | None:
    if voice_off(s) is not None:
        return "needs English voice input"
    st = folder_state(s.whisper_km_model_dir, WHISPER_KM_FILES)
    return None if st == INSTALLED else f"Khmer Whisper model {st} in {s.whisper_km_model_dir}"


def bg_removal_off(s: Settings) -> str | None:
    if not _switch(s.feature_bg_removal, True):
        return "switched off (FEATURE_BG_REMOVAL=false)"
    if s.rembg_model not in REMBG_ALLOWED:
        return f"REMBG_MODEL={s.rembg_model} is not allowed"
    if not _module("rembg"):
        return "the rembg library is not installed"
    if rembg_model_file(s.rembg_model) is None:
        return f"model file {s.rembg_model}.onnx not found (looked in {rembg_candidates(s.rembg_model)[0].parent})"
    return None


def images_off(s: Settings) -> str | None:
    if not _switch(s.feature_images, s.ai_profile == "full"):
        return "switched off (AI_PROFILE=lite or FEATURE_IMAGES=false)"
    if s.image_backend != "mflux":
        return f"IMAGE_BACKEND={s.image_backend} is not supported (only mflux)"
    if not _module("mflux"):
        return "the mflux library is not installed (uv group images)"
    st = flux_state(s.image_model_dir)
    return None if st == INSTALLED else f"FLUX model {st} in {s.image_model_dir}"


def host_chat_switch(s: Settings) -> bool:
    return _switch(s.feature_host_chat, s.ai_profile == "full")


# ---------------------------------------------------------------- network probe


@dataclass(frozen=True)
class Probe:
    at: float  # time.monotonic() when it was taken; 0 = never probed
    ollama_tags: tuple[str, ...] | None = None  # None = Ollama did not answer
    ollama_loaded: tuple[dict, ...] = ()
    searxng_up: bool | None = None  # None = not checked (web search switched off)


@dataclass(frozen=True)
class Features:
    flags: dict[str, bool]
    reasons: dict[str, str] = field(default_factory=dict)  # why each off flag is off, in words (for the log)
    causes: dict[str, str] = field(default_factory=dict)  # each off flag → notInstalled | notRunning
    programs: dict[str, str] = field(default_factory=dict)  # each notRunning flag → the program not answering
    probe: Probe = field(default_factory=lambda: Probe(at=0.0))


def installed(tags: Sequence[str], model: str) -> bool:
    return model in tags or f"{model}:latest" in tags


def evaluate(s: Settings, probe: Probe) -> Features:
    """Pure: the flags for these settings, the files on disk and this probe."""
    flags: dict[str, bool] = {}
    why: dict[str, str] = {}
    causes: dict[str, str] = {}
    programs: dict[str, str] = {}

    def put(name: str, reason: str | None, down: str | None = None) -> None:
        """`down` = the program that does not answer (notRunning); None = notInstalled."""
        flags[name] = reason is None
        if reason is not None:
            why[name] = reason
            causes[name] = NOT_RUNNING if down else NOT_INSTALLED
            if down:
                programs[name] = down

    tags = probe.ollama_tags
    if not host_chat_switch(s):
        put("hostChat", "switched off (AI_PROFILE=lite or FEATURE_HOST_CHAT=false)")
    elif tags is None:
        put("hostChat", f"Ollama is not reachable at {s.ollama_host}", OLLAMA)
    elif not installed(tags, s.ollama_chat_model):
        put("hostChat", f"chat model {s.ollama_chat_model} is not installed in Ollama")
    else:
        put("hostChat", None)

    if not _switch(s.feature_documents, True):  # not ticked in setup: Ollama may never have been installed
        put("documents", "switched off (FEATURE_DOCUMENTS=false)")
    elif tags is None:
        put("documents", f"Ollama is not reachable at {s.ollama_host}", OLLAMA)
    elif not installed(tags, s.ollama_embed_model):
        put("documents", f"embedding model {s.ollama_embed_model} is not installed in Ollama")
    else:
        put("documents", None)

    if not _switch(s.feature_web_search, True):
        put("webSearch", "switched off (FEATURE_WEB_SEARCH=false)")
    elif not flags["documents"]:  # web pages are embedded like documents: the same cause, the same program
        put("webSearch", f"needs Documents ({why['documents']})", programs.get("documents"))
    elif probe.searxng_up is False:
        put("webSearch", f"SearXNG is not reachable at {s.searxng_url}", SEARCH_SERVICE)
    else:
        put("webSearch", None)

    put("translation", translation_off(s))
    put("voice", voice_off(s))
    put("voiceKhmer", voice_khmer_off(s))
    put("bgRemoval", bg_removal_off(s))
    put("images", images_off(s))
    put("tts", None if _switch(s.feature_tts, False) else "read aloud is not part of this build")
    classifiers = s.guard_injection_classifier or s.guard_content_classifier
    put("guardClassifier", None if classifiers else "optional guard classifiers are off")
    return Features(flags={n: flags[n] for n in NAMES}, reasons=why, causes=causes, programs=programs, probe=probe)


async def _ollama(client: httpx.AsyncClient, url: str) -> list[dict] | None:
    try:
        r = await client.get(url)
        r.raise_for_status()
        models = r.json().get("models")
        return list(models) if isinstance(models, list) else None
    except (httpx.HTTPError, ValueError, AttributeError):
        return None


async def _searxng(client: httpx.AsyncClient, base: str) -> bool:
    try:
        r = await client.get(f"{base.rstrip('/')}/healthz", timeout=SEARXNG_TIMEOUT_S)
        return r.status_code < 500  # any answer from the server counts; the search itself reports real errors
    except httpx.HTTPError:
        return False


async def take_probe(s: Settings) -> Probe:
    """One short look at Ollama and SearXNG (in parallel; never raises)."""
    async with httpx.AsyncClient(timeout=OLLAMA_TIMEOUT_S) as client:
        web = _switch(s.feature_web_search, True)
        tags, loaded, sx = await asyncio.gather(
            _ollama(client, f"{s.ollama_host}/api/tags"),
            _ollama(client, f"{s.ollama_host}/api/ps"),
            _searxng(client, s.searxng_url) if web else asyncio.sleep(0, None),
        )
    names = tuple(str(m.get("name")) for m in tags if isinstance(m, dict)) if tags is not None else None
    ps = tuple(
        {"name": str(m.get("name")), "sizeMb": round((m.get("size") or 0) / 1_048_576)}
        for m in loaded or []
        if isinstance(m, dict)
    )
    return Probe(at=time.monotonic(), ollama_tags=names, ollama_loaded=ps, searxng_up=sx)


_probe: Probe | None = None
_cached: Features | None = None
_lock = asyncio.Lock()


def reset() -> None:
    """Forget the cached probe (tests, and after settings change)."""
    global _probe, _cached
    _probe, _cached = None, None


async def get(force: bool = False) -> Features:
    """Current flags. Probes the network at most once per PROBE_TTL_S unless `force`."""
    global _probe, _cached
    asked = time.monotonic()
    probe = _probe
    if force or probe is None or asked - probe.at >= PROBE_TTL_S:
        async with _lock:
            probe = _probe  # another request may have probed while this one waited for the lock
            if probe is None or probe.at < asked - (0 if force else PROBE_TTL_S):
                probe = _probe = await take_probe(get_settings())
    cached = _cached
    if cached is None or cached.probe is not probe:
        cached = _cached = await _any_chat_model(evaluate(get_settings(), probe), get_settings())
    return cached


async def _any_chat_model(f: Features, s: Settings) -> Features:
    """Host chat is on when any installed model can chat, not only OLLAMA_CHAT_MODEL (backend 2026-12-02: with the
    default removed and another model installed, the owner must still be able to pick that one). Decided from
    Ollama's own /api/show capabilities."""
    if f.flags["hostChat"] or f.causes.get("hostChat") != NOT_INSTALLED or not f.probe.ollama_tags:
        return f
    if not host_chat_switch(s):
        return f
    from app.models import host_models

    if not await host_models.from_tags(f.probe.ollama_tags, s.ollama_chat_model):
        return f
    flags = {**f.flags, "hostChat": True}
    drop = {k: v for k, v in f.reasons.items() if k != "hostChat"}
    causes = {k: v for k, v in f.causes.items() if k != "hostChat"}
    return Features(flags=flags, reasons=drop, causes=causes, programs=f.programs, probe=f.probe)


def refusal(name: str, f: Features | None = None) -> dict:
    """{code, message, retryable, details: {feature, reason}} for a feature that is off. Without `f` (or for a
    file-based feature) the reason is notInstalled; with `f`, its cause decides (notRunning is retryable)."""
    if f is not None and f.causes.get(name) == NOT_RUNNING:
        message, reason, retryable = not_running_message(name, f.programs.get(name, OLLAMA)), NOT_RUNNING, True
    else:
        message, reason, retryable = MESSAGES.get(name, FALLBACK_MESSAGE), NOT_INSTALLED, False
    return {
        "code": "FEATURE_UNAVAILABLE",
        "message": message,
        "retryable": retryable,
        "details": {"feature": name, "reason": reason},
    }


def unavailable(name: str, f: Features | None = None) -> ServiceError:
    """The refusal as an error (shared rules: FEATURE_UNAVAILABLE, before any work starts)."""
    body = refusal(name, f)
    extra = {"retryable": body["retryable"], "details": body["details"]}
    return ServiceError(body["code"], body["message"], 503, extra)


def not_reachable(name: str) -> ServiceError:
    """An installed model whose call failed while it was in use (not a refusal): the old, retryable EMBED_FAILED."""
    return ServiceError(
        "EMBED_FAILED", "The embedding model is not available. Is Ollama running?", 503, {"retryable": True}
    )


async def check(name: str) -> Features:
    """The flags after a fresh look when `name` is off in the cached view."""
    f = await get()
    if f.flags[name]:
        return f
    if name in NETWORK:
        return await get(force=True)
    return evaluate(get_settings(), f.probe)  # files may have changed since the cached view: look again


async def require(name: str) -> None:
    """Raise FEATURE_UNAVAILABLE (with its reason) before any work starts when `name` is off after a fresh look."""
    f = await check(name)
    if not f.flags[name]:
        raise unavailable(name, f)


def log_off(f: Features) -> None:
    """One line per feature that is off, with the reason (startup)."""
    for name in NAMES:
        if not f.flags[name]:
            log.info("Feature %s is off (%s): %s", name, f.causes.get(name), f.reasons.get(name, "unknown reason"))
