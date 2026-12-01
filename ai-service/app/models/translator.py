"""Khmer ↔ English translation (AI_SERVICE.md §9, HARNESS.md §6.3).

NLLB-200 distilled 600M as a CTranslate2 int8 model + its SentencePiece tokenizer (no torch/transformers). Model files
live in TRANSLATION_MODEL_DIR (`model.bin`, `sentencepiece.bpe.model`, `shared_vocabulary.json`). When translation is
switched off (FEATURE_TRANSLATION=false) or not installed, every call returns None and the caller says so to the user;
there is no fallback to the chat model (it writes poor Khmer and the user would not know).
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import re
import threading
import time
from collections import OrderedDict
from typing import Any

from app.config import get_settings
from app.models import manager

log = logging.getLogger(__name__)

CODES = {"EN": "eng_Latn", "KM": "khm_Khmr"}
BATCH = 16
MAX_PIECES = 200
_CACHE: OrderedDict[str, str] = OrderedDict()
_CACHE_SIZE = 2000
_LOCK = asyncio.Lock()
_KM_GAP = re.compile(r"(?<=[\u1780-\u17ff])[ \u200b]+(?=[\u1780-\u17ff])")


class _Nllb:
    def __init__(self) -> None:
        import ctranslate2  # type: ignore[import-not-found]
        import sentencepiece as spm  # type: ignore[import-not-found]

        d = get_settings().translation_model_dir
        self.sp = spm.SentencePieceProcessor(model_file=str(d / "sentencepiece.bpe.model"))
        self.tr = ctranslate2.Translator(str(d), device="cpu", compute_type="int8")

    def translate(self, sentences: list[str], src: str, tgt: str) -> list[str]:
        toks = [[CODES[src], *self.sp.encode(s, out_type=str), "</s>"] for s in sentences]
        res = self.tr.translate_batch(
            toks,
            target_prefix=[[CODES[tgt]]] * len(toks),
            beam_size=4,
            max_decoding_length=min(256, 2 * max(len(t) for t in toks) + 16),
            repetition_penalty=1.2,
            no_repeat_ngram_size=4,
        )
        out = [self.sp.decode(r.hypotheses[0][1:]) for r in res]
        # NLLB writes a space between Khmer words; written Khmer has none.
        return [_KM_GAP.sub("", t) for t in out] if tgt == "KM" else out


_nllb: _Nllb | None = None
_nllb_lock = threading.Lock()
_nllb_failed_at = 0.0
_RETRY_LOAD_S = 60.0


def _unload() -> None:
    global _nllb
    with _nllb_lock:
        _nllb = None


manager.register("nllb", _unload)


def _engine() -> _Nllb | None:
    """Blocking (loads about 600 MB on first use): call it from a worker thread. A failed load is retried after a
    minute instead of disabling translation until the service restarts."""
    global _nllb, _nllb_failed_at
    if _nllb is not None:
        return _nllb
    if not available() or time.monotonic() - _nllb_failed_at < _RETRY_LOAD_S:
        return None
    with _nllb_lock:
        if _nllb is None:
            try:
                _nllb = _Nllb()
            except Exception as e:  # noqa: BLE001 — optional model: any load failure means "not available"
                log.warning("translation model unavailable: %s", e)
                _nllb_failed_at = time.monotonic()
                return None
        return _nllb


def available() -> bool:
    """Switched on and the model folder complete (app/features.py, the same check as the `translation` flag)."""
    from app import features

    return features.translation_off(get_settings()) is None


def _pack(units: list[str], sp: Any, joiner: str) -> list[str]:
    """Join consecutive units into parts of at most MAX_PIECES tokens."""
    out: list[str] = []
    cur, size = "", 0
    for u in units:
        n = len(sp.encode(u))
        if cur and size + n > MAX_PIECES:
            out.append(cur)
            cur, size = "", 0
        cur = f"{cur}{joiner}{u}" if cur else u
        size += n
    if cur:
        out.append(cur)
    return out


def _split_long(sentence: str, sp: Any) -> list[str]:
    """A sentence over MAX_PIECES tokens is cut at commas, then between words (Khmer: segmenter words), so the
    decoder limit never silently drops the end of it."""
    if sp is None or len(sp.encode(sentence)) <= MAX_PIECES:
        return [sentence]
    out: list[str] = []
    for part in (p for p in re.split(r"(?<=[,;،])\s+", sentence) if p.strip()):
        if len(sp.encode(part)) <= MAX_PIECES:
            out.append(part)
            continue
        words = part.split()
        if len(words) > 1:
            out += _pack(words, sp, " ")
            continue
        try:
            import khmercut

            out += _pack([t for t in khmercut.tokenize(part) if t], sp, "")
        except Exception:  # noqa: BLE001 — no segmenter: cut by length
            out += [part[i : i + 300] for i in range(0, len(part), 300)]
    return out or [sentence]


async def translate_sentences(sentences: list[str], src: str, tgt: str) -> list[str] | None:
    """Plain sentences (no Markdown). None if no translator is available."""
    if not sentences:
        return []
    if not available():  # switched off or not installed: never load anything
        return None
    eng = await asyncio.to_thread(_engine)
    if eng is None:
        return None
    results: list[str] = []
    todo: list[tuple[int, list[str]]] = []
    for i, s in enumerate(sentences):
        key = hashlib.sha256(s.encode()).hexdigest() + src + tgt
        if key in _CACHE:
            _CACHE.move_to_end(key)
            results.append(_CACHE[key])
        else:
            results.append("")
            todo.append((i, []))
    if not todo:
        return results

    def work() -> list[str]:
        with manager.using("nllb"):
            for n, (i, _) in enumerate(todo):
                todo[n] = (i, _split_long(sentences[i], eng.sp))
            flat = [p for _, parts in todo for p in parts]
            done: list[str] = []
            for j in range(0, len(flat), BATCH):
                done += eng.translate(flat[j : j + BATCH], src, tgt)
            return done

    async with _LOCK:  # CTranslate2 on CPU: one job at a time; the lock is held until the thread has finished
        translated = await manager.run_blocking(work)
    k = 0
    for i, parts in todo:
        joined = " ".join(translated[k : k + len(parts)])
        k += len(parts)
        results[i] = joined
        key = hashlib.sha256(sentences[i].encode()).hexdigest() + src + tgt
        _CACHE[key] = joined
        if len(_CACHE) > _CACHE_SIZE:
            _CACHE.popitem(last=False)
    return results


# ---------------------------------------------------------------- Markdown-safe translation (§6.3)

_FENCE = re.compile(r"^```")
_PREFIX = re.compile(r"^(\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)*)")
_PROTECT = re.compile(r"`[^`\n]+`|https?://\S+|www\.\S+")
_CITE = re.compile(r"\s*\[(\d+(?:\s*,\s*\d+)*)\]")
# Khmer sentence ends (។ ៕) are usually written without a following space, so they split on their own.
_SENT = re.compile(r"(?<=[.!?])\s+|(?<=[។៕])\s*")
_END = re.compile(r"([.!?។៕:;]+)\s*$")


async def translate_markdown(text: str, src: str, tgt: str) -> str | None:
    """Translate Markdown keeping structure, code, URLs and citations. None if no translator is available."""
    lines = text.split("\n")
    in_code = False
    jobs: list[tuple[int, int, str, str, list[str], str]] = []  # (line, sentence index, prefix, body, keep, cites)
    pieces: dict[int, list[str]] = {}
    for li, raw in enumerate(lines):
        if _FENCE.match(raw.strip()):
            in_code = not in_code
            continue
        if in_code or not raw.strip():
            continue
        prefix = _PREFIX.match(raw).group(1)  # type: ignore[union-attr]
        body = raw[len(prefix) :]
        sents = [s for s in _SENT.split(body) if s.strip()]
        pieces[li] = [prefix]
        for si, s in enumerate(sents):
            cites = " ".join(f"[{m.group(1)}]" for m in _CITE.finditer(s))
            s = _CITE.sub("", s)
            keep: list[str] = []

            def hold(m: re.Match[str], keep: list[str] = keep) -> str:
                keep.append(m.group(0))
                return f"X{len(keep)}"

            s = _PROTECT.sub(hold, s)
            jobs.append((li, si, prefix, s, keep, cites))
    if not jobs:
        return text
    out = await translate_sentences([j[3] for j in jobs], src, tgt)
    if out is None:
        return None
    built: dict[int, list[str]] = {}
    for (li, _si, _prefix, s_src, keep, cites), t in zip(jobs, out, strict=True):
        ok = all(f"X{i + 1}" in t for i in range(len(keep)))
        sent = t if ok else s_src  # a lost placeholder → keep this sentence in the source language
        for i, val in enumerate(keep):
            sent = sent.replace(f"X{i + 1}", val, 1)
        if cites:
            m = _END.search(sent)
            sent = f"{sent[: m.start()]} {cites}{m.group(1)}" if m else f"{sent} {cites}"
        built.setdefault(li, []).append(sent.strip())
    for li, sents in built.items():
        tail = "  " if lines[li].endswith("  ") else ""  # a Markdown hard line break stays one
        lines[li] = pieces[li][0] + " ".join(sents) + tail
    return "\n".join(lines)
