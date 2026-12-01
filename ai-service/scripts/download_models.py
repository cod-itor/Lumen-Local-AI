"""Per-feature model downloads (CLAUDE.md §5). Only what a feature needs; nothing runs without a flag.

    uv run python scripts/download_models.py --check        # what is installed (no network, changes nothing)
    uv run python scripts/download_models.py --voice-en     # Whisper small EN (~0.5 GB, MIT)
    uv run python scripts/download_models.py --voice-km     # Khmer Whisper fine-tune → CTranslate2 int8 (~0.3 GB kept)
    uv run python scripts/download_models.py --voice        # both voice pieces
    uv run python scripts/download_models.py --translation  # NLLB-200 distilled 600M → CTranslate2 int8 (~0.6 GB kept)
    uv run python scripts/download_models.py --background   # rembg isnet-general-use (~0.17 GB, Apache-2.0)
    uv run --group images python scripts/download_models.py --images  # FLUX.2 [klein] 4B, mflux 4-bit (~4.6 GB)

--translation and --voice-km download the original model (about 3 GB) and convert it in a temporary virtualenv
(torch + transformers, pinned) in the system temp folder. Both need TEMP_FREE_GB free there and are checked first;
the temporary folder and any half-converted output are removed afterwards, also on failure and on Ctrl+C. NLLB is
CC-BY-NC-4.0 (non-commercial).

Every requested piece runs on its own: one failure does not stop the others. "Already installed" means complete (the
same file lists as the AI service's feature flags, app/features.py), so a half-finished folder is repaired. One
result line per piece:

    <piece>: installed (<path>) | already installed (<path>) | FAILED: <reason>

Exit code 0 when every requested piece is installed, 1 when any failed, 130 on Ctrl+C.

--check prints one line per piece, always all five in this order, tab-separated, and exits 0:

    <piece>\t<state>\t<size_mb>\t<path>

    piece    voice-en | voice-km | translation | background | images
    state    installed | missing | incomplete
    size_mb  whole MB on disk (0 when missing)
    path     the model folder (background: the model file, or where it would be downloaded)

Example:

    voice-en	installed	464	/…/ai-service/models/faster-whisper-small

--check reads only the disk: whether a feature is on also depends on its library (rembg, faster-whisper, the uv group
`images`) and its switch in .env, which the AI service reports in /capabilities.
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path

SERVICE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SERVICE))

from app import features  # noqa: E402 — after the path insert
from app.config import Settings  # noqa: E402

CONVERTER_PINS = [
    "torch==2.14.1",
    "transformers==4.57.6",
    "ctranslate2==4.8.3",
    "sentencepiece==0.2.2",
    "protobuf==7.36.2",
]
NLLB = "facebook/nllb-200-distilled-600M"
WHISPER_EN_REPO = "Systran/faster-whisper-{name}"  # MIT, CTranslate2 conversion of openai/whisper
WHISPER_KM = "seanghay/whisper-small-khmer-v2"  # Apache-2.0; base Whisper is unusable for Khmer (AI_SERVICE.md §11.1)
IMAGE_REPO = "Runpod/FLUX.2-klein-4B-mflux-4bit"  # Apache-2.0, 4-bit quantization of black-forest-labs/FLUX.2-klein-4B

PIECES = ("voice-en", "voice-km", "translation", "background", "images")
TEMP_FREE_GB = 6.0  # original model (~3 GB) + temporary torch/transformers environment
OUT_FREE_GB = 1.0  # the converted model in models/


class PieceFailed(Exception):
    """A piece could not be installed; the message is the reason shown to the person."""


def settings() -> Settings:
    """The AI service settings (.env and environment). This script never uses the internal token, so it works before
    one is set."""
    return Settings(internal_token=os.environ.get("INTERNAL_TOKEN") or "download-models-only").resolve_paths()


# ---------------------------------------------------------------- --check


def _size_mb(p: Path) -> int:
    try:
        if p.is_file():
            return round(p.stat().st_size / 1_048_576)
        total = 0
        for root, _dirs, files in os.walk(p):
            for f in files:
                try:
                    total += (Path(root) / f).stat().st_size
                except OSError:
                    continue
        return round(total / 1_048_576)
    except OSError:
        return 0


def state(piece: str, s: Settings) -> tuple[str, Path]:
    """(installed | missing | incomplete, path) for one piece, from the disk only."""
    if piece == "voice-en":
        d = features.whisper_en_dir(s)
        return features.folder_state(d, features.WHISPER_EN_FILES), d
    if piece == "voice-km":
        d = s.whisper_km_model_dir
        return features.folder_state(d, features.WHISPER_KM_FILES), d
    if piece == "translation":
        d = s.translation_model_dir
        return features.folder_state(d, features.NLLB_FILES), d
    if piece == "background":
        found = features.rembg_model_file(s.rembg_model)
        if found is not None:
            return features.INSTALLED, found
        present = features.rembg_first_existing(s.rembg_model)  # there, but empty or cut short: rembg would load it
        if present is not None:
            return features.INCOMPLETE, present
        return features.MISSING, features.rembg_candidates(s.rembg_model)[0]
    if piece == "images":
        d = s.image_model_dir
        return features.flux_state(d), d
    raise ValueError(piece)


def check_lines(s: Settings) -> list[str]:
    lines = []
    for piece in PIECES:
        st, path = state(piece, s)
        size = _size_mb(path) if st != features.MISSING else 0
        lines.append(f"{piece}\t{st}\t{size}\t{path}")
    return lines


# ---------------------------------------------------------------- downloads


def _free_gb(p: Path) -> float:
    while not p.exists():
        p = p.parent
    return shutil.disk_usage(p).free / 1e9


def _need_space(temp: Path, out: Path) -> None:
    if (free := _free_gb(temp)) < TEMP_FREE_GB:
        raise PieceFailed(f"needs {TEMP_FREE_GB:.0f} GB free in {temp} for the conversion, only {free:.1f} GB free")
    if (free := _free_gb(out)) < OUT_FREE_GB:
        raise PieceFailed(f"needs {OUT_FREE_GB:.0f} GB free in {out.parent}, only {free:.1f} GB free")


def _uv() -> str:
    uv = shutil.which("uv")
    if not uv:
        raise PieceFailed("uv is required (https://docs.astral.sh/uv/)")
    return uv


def _replace(staging: Path, out: Path) -> None:
    """Move a finished folder into place (the old, incomplete one is removed)."""
    if out.exists():
        shutil.rmtree(out)
    staging.rename(out)


def _convert(
    repo: str,
    out: Path,
    extra_args: list[str],
    need: tuple[features.Need, ...],
    after: Callable[[Path, Path], None] | None = None,
) -> None:
    """Download `repo` and convert it to CTranslate2 int8 in a temporary venv. The output is built next to `out` and
    moved into place only when complete; the temporary folder and the half-built output are removed on any failure
    and on Ctrl+C."""
    uv = _uv()
    temp = Path(tempfile.gettempdir())
    _need_space(temp, out)
    out.parent.mkdir(parents=True, exist_ok=True)
    staging = out.parent / f".{out.name}.partial"
    shutil.rmtree(staging, ignore_errors=True)
    try:
        with tempfile.TemporaryDirectory(prefix="lumen-convert-", ignore_cleanup_errors=True) as tmp:
            venv, hf = Path(tmp) / ".venv", Path(tmp) / "hf"
            subprocess.run([uv, "venv", "-q", "--python", "3.12", str(venv)], check=True)  # noqa: S603
            subprocess.run(  # noqa: S603
                [uv, "pip", "install", "-q", "--python", str(venv / "bin" / "python"), *CONVERTER_PINS], check=True
            )
            env = {"HF_HOME": str(hf), "HF_HUB_DISABLE_TELEMETRY": "1", "PATH": "/usr/bin:/bin"}
            converter = str(venv / "bin" / "ct2-transformers-converter")
            cmd = [converter, "--model", repo, "--output_dir", str(staging), "--quantization", "int8", *extra_args]
            subprocess.run([*cmd, "--force"], check=True, env=env)  # noqa: S603
            if after is not None:
                after(hf, staging)
        if features.folder_state(staging, need) != features.INSTALLED:
            raise PieceFailed(f"the conversion of {repo} did not produce every file")
        _replace(staging, out)
    except subprocess.CalledProcessError as e:
        raise PieceFailed(f"{Path(str(e.cmd[0])).name} failed (exit {e.returncode})") from e
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def translation(s: Settings, repo: str = NLLB) -> str:
    out = s.translation_model_dir
    if repo != NLLB:  # e.g. facebook/nllb-200-distilled-1.3B → models/nllb-200-distilled-1.3B-int8
        out = s.models_dir / f"{repo.split('/')[-1]}-int8"
    if features.folder_state(out, features.NLLB_FILES) == features.INSTALLED:
        return f"already installed ({out})"

    def copy_tokenizer(hf: Path, staging: Path) -> None:
        spm = next(hf.glob(f"hub/models--{repo.replace('/', '--')}/snapshots/*/sentencepiece.bpe.model"), None)
        if spm is None:
            raise PieceFailed("sentencepiece.bpe.model was not in the download")
        shutil.copy(spm, staging / "sentencepiece.bpe.model")

    _convert(repo, out, [], features.NLLB_FILES, copy_tokenizer)
    return f"installed ({out})"


def voice_en(s: Settings) -> str:
    out = features.whisper_en_dir(s)
    if features.folder_state(out, features.WHISPER_EN_FILES) == features.INSTALLED:
        return f"already installed ({out})"
    from huggingface_hub import snapshot_download

    snapshot_download(WHISPER_EN_REPO.format(name=s.whisper_en_model), local_dir=out)  # resumes a cut download
    if features.folder_state(out, features.WHISPER_EN_FILES) != features.INSTALLED:
        raise PieceFailed(f"the download into {out} is missing files")
    return f"installed ({out})"


def voice_km(s: Settings) -> str:
    out = s.whisper_km_model_dir
    if features.folder_state(out, features.WHISPER_KM_FILES) == features.INSTALLED:
        return f"already installed ({out})"
    _convert(WHISPER_KM, out, ["--copy_files", "tokenizer.json", "preprocessor_config.json"], features.WHISPER_KM_FILES)
    return f"installed ({out})"


def background(s: Settings) -> str:
    name = s.rembg_model
    if name not in features.REMBG_ALLOWED:
        raise PieceFailed(f"REMBG_MODEL={name} is not allowed (only {', '.join(sorted(features.REMBG_ALLOWED))})")
    found = features.rembg_model_file(name)
    if found is not None:
        return f"already installed ({found})"
    # rembg loads the first file that exists, whatever its size, and never downloads over it: a cut-short file is
    # moved aside (kept as <file>.incomplete, not deleted) so rembg uses a complete copy or downloads a new one.
    while (stub := features.rembg_first_existing(name)) is not None and features.rembg_model_file(name) is None:
        aside = stub.with_name(stub.name + ".incomplete")
        try:
            os.replace(stub, aside)
        except OSError as e:
            raise PieceFailed(f"could not move the incomplete {stub} aside: {e}") from e
        print(f"background: moved the incomplete {stub} to {aside}", flush=True)
    found = features.rembg_model_file(name)
    if found is not None:  # a complete copy in rembg's other location
        return f"already installed ({found})"
    from rembg import new_session

    new_session(name)  # downloads once into rembg's model folder (~/.rembg/models/<name>/ unless REMBG_HOME is set)
    found = features.rembg_model_file(name)
    if found is None:
        raise PieceFailed(f"rembg did not save {name}.onnx")
    return f"installed ({found})"


def images(s: Settings) -> str:
    out = s.image_model_dir
    if features.flux_state(out) == features.INSTALLED:
        return f"already installed ({out})"
    from huggingface_hub import snapshot_download

    snapshot_download(IMAGE_REPO, local_dir=out)  # resumes a cut download
    if features.flux_state(out) != features.INSTALLED:
        raise PieceFailed(f"the download into {out} is missing files")
    return f"installed ({out})"


def run(selected: list[tuple[str, Callable[[], str]]]) -> int:
    """Each piece on its own; one result line each. 0 = all installed, 1 = some failed."""
    failed = False
    for name, job in selected:
        try:
            print(f"{name}: {job()}", flush=True)
        except KeyboardInterrupt:
            print(f"{name}: FAILED: cancelled", flush=True)
            raise
        except Exception as e:  # noqa: BLE001 — any failure of one piece is reported and the next piece runs
            failed = True
            print(f"{name}: FAILED: {e}", flush=True)
    return 1 if failed else 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="print what is installed; no network, changes nothing")
    ap.add_argument("--voice-en", action="store_true", help="faster-whisper small (English voice input)")
    ap.add_argument("--voice-km", action="store_true", help="Khmer Whisper fine-tune (Khmer voice input)")
    ap.add_argument("--voice", action="store_true", help="both --voice-en and --voice-km")
    ap.add_argument("--translation", action="store_true", help="NLLB-200 600M int8 for Khmer ↔ English")
    ap.add_argument("--translation-model", default=NLLB, help="NLLB repo for --translation (official facebook/*)")
    ap.add_argument("--background", action="store_true", help="rembg isnet-general-use for background removal")
    ap.add_argument("--images", action="store_true", help="FLUX.2 [klein] 4B 4-bit (needs `uv run --group images`)")
    args = ap.parse_args(argv)
    s = settings()
    wanted = {
        "voice-en": args.voice_en or args.voice,
        "voice-km": args.voice_km or args.voice,
        "translation": args.translation,
        "background": args.background,
        "images": args.images,
    }
    if args.check:
        if any(wanted.values()):
            ap.error("--check cannot be combined with download flags")
        print("\n".join(check_lines(s)))
        return 0
    if not any(wanted.values()):
        ap.print_help()
        return 0
    jobs: dict[str, Callable[[], str]] = {
        "voice-en": lambda: voice_en(s),
        "voice-km": lambda: voice_km(s),
        "translation": lambda: translation(s, args.translation_model),
        "background": lambda: background(s),
        "images": lambda: images(s),
    }
    try:
        return run([(p, jobs[p]) for p in PIECES if wanted[p]])
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
