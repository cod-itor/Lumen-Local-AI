# Lumen — Local AI Learning Assistant

A private study partner whose AI runs on your own machine, in Khmer and English. Chat with sources, ask your own
documents, search the web with approval, follow learning paths with quizzes, make images and talk instead of typing —
with a model harness (rules, guardrails, grounding checks and a Model Test) around whichever model you choose.

| Tab / page | What it does |
|---|---|
| Chat | Answers with the model you picked; web search (SearXNG) is on by default, with sources, and is switched in the rules panel (the shield in the message bar) |
| Documents | Upload PDF / DOCX / TXT / Markdown; answers cite the pages they came from, or say they couldn't find it |
| Learn | Short interview → learning plan you approve → lessons → quizzes (≥ 70 % unlocks the next step) |
| Image | Clarifying questions → a better prompt you approve → images (FLUX.2 klein, optional) → background removal |
| Voice | Mic button in every composer: live English / Khmer transcription |
| Model Test (`/test`) | Scores any model inside the harness (safety, injection, documents, tools, JSON, Khmer) |
| Settings | Models (host, in-browser WebLLM, your own Ollama), language, privacy |

## Requirements

macOS on Apple Silicon (built and tested on an M1 Pro with 16 GB), about 15 GB of free disk (+6 GB for images),
[Docker Desktop](https://www.docker.com/products/docker-desktop/), [Ollama](https://ollama.com/download),
JDK 21+ (`brew install --cask temurin@21`), [uv](https://docs.astral.sh/uv/) (`brew install uv`) and Node 20+.

## Install with one line

```bash
curl -fsSL https://raw.githubusercontent.com/cod-itor/Lumen-Local-AI/main/install.sh | sh
```

It clones Lumen into `~/lumen` (`LUMEN_HOME` changes it) and adds the command `lumen` to `~/.local/bin` (it shows
the line to put that folder on your PATH for zsh, bash and fish, and offers to add it). It never uses sudo and
never deletes anything; it needs git and works on macOS and Linux (Windows through WSL). Then:

```bash
lumen            # start Lumen; the first time it runs setup first
lumen setup      # choose features again, install what is missing
lumen check      # only check (setup's and start's checks; changes nothing)
lumen stop | status | update | logs [part] | where | uninstall | version | help
```

`lumen update` refuses while you have local changes and says when `lumen setup` is needed afterwards. `lumen
uninstall` removes only the command unless you confirm more; it never removes Docker's data or Ollama models (it
prints those commands for you). The one-line install works only once `install.sh` is on GitHub `main` and only while
the repository is public; otherwise clone the repository and use `./setup.sh` / `./start.sh` as below
(`scripts/lumen` works from a clone too).

## Set up and run

```bash
./setup.sh --check    # only check this computer: tools, memory, disk, ports (changes nothing)
./setup.sh            # checks, asks which features you want, then installs only those
./start.sh            # starts everything and opens http://localhost:3000 — Ctrl+C stops it (logs in logs/)
./start.sh --check    # only check whether Lumen can start now, and what start would rebuild
```

On a computer where setup has never run, `./start.sh` (and `lumen`) runs setup first: it prints "Lumen has not
been set up on this computer yet, starting setup", runs the normal setup and then starts with what was chosen.
Without a terminal (a script, a pipe, CI) it asks nothing, says setup is needed and exits with an error;
`--no-setup` turns this off, and `--check`, `--status` and `--stop` never run setup.

**setup.sh** checks the computer first and names every problem with a code (`LUMEN-…`), why it matters and what
to do. Missing tools can be installed with Homebrew (`--install-tools`, or it asks). It then lets you pick a preset
(normal, recommended, everything) or single features, writes the `.env` files with fresh secrets (never printed),
and downloads and builds only what the choice needs. Run it again at any time to add or remove a feature; a
second run only does what is missing, and a feature you turn off keeps its files. Useful options: `--yes` (no
questions), `--features chat,documents,web,voice-en`, `--images` (FLUX.2 klein 4B, ~6 GB), `--no-start`,
`--help` for the rest. Step logs are in `.lumen/logs/`.

**start.sh** never downloads anything (apart from running setup on a first run). It opens Docker Desktop and Ollama when they are closed, starts only the
parts the saved choice needs (on 127.0.0.1), rebuilds the website or backend when the code is newer than the
build (when a rebuild fails it starts the previous build and names the error and its log), and then keeps watching: a part that stops, Docker or Ollama going away, or low memory is reported in the
same window. Ctrl+C stops only what this start started (containers keep their data; Docker Desktop and an Ollama
app that was already open are left running). From another terminal: `./start.sh --status`, `./start.sh --stop`.
`--no-open` skips opening the browser; `LUMEN_BACKEND_MEMORY=2g ./start.sh` gives the backend more memory.

Sign up in the app; every account is a normal account (`ADMIN_EMAILS` in the backend `.env` sets an admin role that unlocks nothing yet: there are no admin screens). Without `--images` the Image tab
still writes prompts but shows "Image generation needs the host machine" instead of generating.

| Service | Port |
|---|---|
| Frontend (Next.js) | 3000 |
| Backend (Spring Boot, Swagger at `/swagger-ui.html`) | 8080 |
| AI service (FastAPI, internal only) | 8001 |
| Postgres (pgvector) | 5433 |
| SearXNG | 8888 |
| Ollama | 11434 |

## Demo version (no backend)

A copy of the website that runs entirely in the browser, for showing the UI. Every page works the same, but answers,
documents, images, learning paths and Model Test results are sample data made in the browser, and accounts stay in
that browser's storage. The real app is not changed: the demo code is left out of the normal build.

```bash
cd frontend
npm run dev:demo                          # http://localhost:3100
npm run build:demo && npm run start:demo  # production build in .next-demo (the real .next is untouched)
```

Vercel: import the repo, set **Root Directory** to `frontend`, add the environment variable
`NEXT_PUBLIC_LUMEN_DEMO=1`, and keep the default build command (`next build`). Nothing else is needed.

## Layout

| Folder | What |
|---|---|
| `frontend/` | Next.js app (UI) |
| `backend/` | Spring Boot API — auth, data, turn orchestration, jobs, voice relay |
| `ai-service/` | Python FastAPI — harness core, retrieval, guardrails, translation, images, speech |
| `rules/` | Prompts, guardrails, thresholds, model catalog, Model Test suite (the only place they live) |
| `docs/` | Full specification (`API_CONTRACT.md` = API source of truth, `HARNESS.md` = AI behaviour) |
| `CLAUDE.md` | Working notes: architecture, commands, decisions log, known issues |

## Tests and tools

```bash
cd backend && ./mvnw test
cd ai-service && uv run pytest && uv run ruff check .
cd frontend && npx tsc --noEmit && npx eslint src && npx next build
cd ai-service && uv run python scripts/validate_rules.py                       # rules/ checks
cd ai-service && uv run python scripts/run_evals.py --mode QUICK|FULL           # Model Test on the host model
cd ai-service && uv run python scripts/calibrate.py --retrieval --support --tokens   # threshold calibration
bash scripts/tests/run-tests.sh [start|install]                                 # setup.sh, start.sh, install.sh, lumen with fake tools
```

Change anything in `rules/` → run the Model Test and note the score in `CLAUDE.md` → Decisions.

## Good to know

- Everything stays on this machine. Safari can't reach a local Ollama; use Chrome or Edge for "your own Ollama" and
  in-browser models (WebGPU). Never set `OLLAMA_ORIGINS=*`.
- Khmer quality depends on small local models (NLLB 600M translation, a Whisper fine-tune); a native speaker should
  review Khmer answers before relying on them.
- Non-commercial only: NLLB (CC-BY-NC-4.0) is used for translation. Background removal uses `isnet-general-use`
  (Apache-2.0), FLUX.2 klein 4B is Apache-2.0, Whisper models are MIT / Apache-2.0.
