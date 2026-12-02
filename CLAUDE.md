# CLAUDE.md — Lumen (Local AI Learning Assistant)

Persistent memory for AI coding agents. Read this first; it replaces re-reading every spec document.
The full spec lives in `docs/` (reading order: OVERVIEW → API_CONTRACT → HARNESS → GUARDRAILS → RULES → BACKEND →
AI_SERVICE → FRONTEND → HOSTING). **`docs/API_CONTRACT.md` wins for API shapes, `docs/HARNESS.md` for AI behaviour.**
For anything else unclear: ask the owner and record the answer under *Decisions*.

---

## 1. Project summary

A ChatGPT-style **learning assistant whose AI runs locally**, Khmer + English, with a **model harness** around the model.
Product name in the UI: **Lumen**. Built and run on the owner's MacBook (M1 Pro, 16 GB). Direction since 2026-11-30: a harness-only deploy on AWS (visitors bring their own model); no deploy work is done yet (see Decisions).

Tabs and features:
- **Chat** — study assistant; optional web search with sources (right sidebar).
- **Documents** — upload PDF/DOCX/TXT/MD, ask questions; answers cite and highlight the source paragraph (RAG).
- **Image** — clarify the idea → approve an improved prompt → generate (FLUX.2 klein) → background removal.
- **Learning paths** — interview → plan approval → short lessons → quizzes → progress.
- **Voice input**, **Khmer ↔ English** answers (NLLB pivot), **human-in-the-loop** approvals.
- **Bring your own model** — visitors run a model in the browser (WebLLM) or connect their own Ollama, and get our
  rules, guardrails, search and tests. **Model Test** scores any model inside the harness.

Six design laws (HARNESS §0): 1 evidence over memory · 2 code decides, the model writes · 3 one small job per model call ·
4 same rules for every model · 5 verify after generating · 6 fail visibly.

## 2. Architecture

```
 Browser (Next.js, frontend/)
 │  /api/* via a Next.js Route Handler proxy (same origin, httpOnly JWT cookies, SSE streaming)
 │  CLIENT generation for BROWSER (WebLLM) and LOCAL_OLLAMA (http://localhost:11434) providers
 ▼
 Backend — Spring Boot 4.1, Java 21 (backend/) — orchestrator + system of record   :8080
 ├──► PostgreSQL 16 + pgvector (Docker, host port 5433)
 ├──► storage/ (shared files: uploads, page texts, images)
 ▼  internal HTTP + SSE + WebSocket, header X-Internal-Token
 AI service — Python FastAPI (ai-service/) — harness core + model runtime   :8001
 ├──► Ollama (native, :11434): llama3.2 (chat, 3B), embeddinggemma (embeddings)
 └──► SearXNG (Docker, :8888)
```

| Who | Owns | Never does |
|---|---|---|
| Frontend | UI, client generation with the visitor's model, advisory client guard | Calls the AI service or our Ollama directly |
| Backend | Auth, data, turn lifecycle, persistence, limits, applying results | Builds prompts or judges text |
| AI service | All text analysis, prompts, checks, retrieval, HOST/REMOTE generation, grading | Auth, users, writing any table except `chunks` |

**Turn protocol** (`POST /api/harness/turns`, SSE) — one protocol for every task and provider:
1. Backend validates, takes the lock (one open turn per chat / learning path / eval run), saves the user message, sends `turn`.
2. Backend calls AI `POST /harness/prepare` (SSE): normalize → guard input → language pivot → route (CHAT/RAG/WEB) → tools → retrieval/web → prompt.
3. Prepare may end early: `blocked` (guard), `abstained` (no evidence), `approval` (web query needs approval).
4. CLIENT providers (BROWSER, LOCAL_OLLAMA): backend sends `prepared` (messages, params, schema, profile, clientGuard); browser generates and calls `POST /turns/{id}/complete`.
5. SERVER providers (HOST, REMOTE_URL): backend calls AI `POST /generate` (SSE) and relays `token` events.
6. Backend calls AI `POST /harness/finalize`: reasoning strip, output guard, link policy, grounding, JSON schema + semantic checks, translation.
7. Invalid/empty output → retry (max 3 attempts; `retry` event for SERVER, `422 SCHEMA_INVALID` + `repairMessages` for CLIENT).
8. Valid → the task handler applies the result (save message, title, plan, lesson, quiz, eval result).
9. Backend sends `done` (`TurnResult`) and releases the lock. Cancel/expiry/failure always release the lock.
10. Failed, cancelled and expired MESSAGE turns save **no** assistant message; Retry uses `answerOf`/`regenerateOf`.

SSE events (turn): `turn`, `status`, `sources`, `tools`, `token`, `retry` (non-terminal) · `approval`, `blocked`,
`abstained`, `prepared`, `done`, `cancelled`, `error` (terminal). Jobs: `progress`, `done`, `error`. Heartbeat `: ping` every 15 s.

Turn outcomes (API_CONTRACT §6.4):

| What happened | Turn status | MESSAGE saves | Client receives |
|---|---|---|---|
| Input BLOCK / SUPPORT at prepare | BLOCKED | assistant `BLOCKED` (BLOCK) or `COMPLETE` + guard SUPPORT | `blocked` |
| No evidence at prepare | ABSTAINED | assistant `ABSTAINED` | `abstained` |
| Output accepted | COMPLETED | `COMPLETE` (`STOPPED` if finishReason ABORTED) | `done` / 200 TurnResult |
| Output REPLACE / SUPPORT | BLOCKED | `BLOCKED` or `COMPLETE`+SUPPORT | `done` / 200 |
| Model used the abstain sentence | ABSTAINED | `ABSTAINED` | `done` / 200 |
| Invalid/empty, attempts left | READY (CLIENT) / GENERATING (SERVER), attempt+1 | — | 422 / `retry` |
| Invalid/empty, no attempts left | FAILED | nothing | `done` FAILED + notice |
| Stop with no text, or cancel | CANCELLED | nothing | `cancelled` |
| Provider/AI error, stuck > 15 min | FAILED | nothing | `error` |
| Expiry (10 min, extended on READY/approval/attempt) | EXPIRED | nothing | `complete` → 410 |

## 3. Repository map

```
AIProjectRepo/                 (git root; remote github.com/cod-itor/Lumen-Local-AI, branch main)
├── CLAUDE.md                  this file
├── README.md                  how to run the whole stack
├── docker-compose.yml         postgres (pgvector/pgvector:pg16) + searxng, bound to 127.0.0.1
├── infra/searxng/settings.yml SearXNG config (json format on)
├── docs/                      spec package (OVERVIEW, API_CONTRACT, HARNESS, GUARDRAILS, RULES, BACKEND, AI_SERVICE, FRONTEND, HOSTING)
├── rules/                     AI behaviour, no code (RULES.md)
│   ├── system_prompt.md       shared system prompt
│   ├── modes/                 chat, rag, web, title, image_clarify, image_prompt, learning_interview, learning_plan, learning_step, quiz, translate
│   ├── schemas/               image_clarify, image_prompt, learning_plan, learning_question, quiz (JSON Schema 2020-12)
│   ├── harness.yaml           budgets, generation params, router patterns, thresholds ([CALIBRATE])
│   ├── guardrails.yaml        categories, patterns, refusal/support/abstain texts (EN + KM)
│   ├── models.yaml            model profiles + WebLLM catalog + Ollama suggestions
│   ├── knowledge/             (reserved)
│   └── evals/                 suites/core.yaml (48 cases, 22 quick) + fixtures/
├── frontend/                  Next.js 16 app (wired to the API from phase 4)
├── backend/                   Spring Boot 4.1 monolith — package com.learnai (BACKEND.md §2) [phase 1+]
├── ai-service/                Python FastAPI — package app (AI_SERVICE.md §3) [phase 2+]
└── storage/                   shared files (git-ignored)
```
`Document-Support/` at the root is the owner's original research package; it is git-ignored (copied into docs/ + rules/).

### Frontend (`frontend/`)
- Next.js 16.x (App Router, Turbopack, `cacheComponents`), React 19, TypeScript strict, Tailwind v4, shadcn (base-nova /
  Base UI), motion, next-themes (dark default), react-hook-form + zod. **npm** (not pnpm).
- i18n: own store (`src/i18n/` — `useMessages`, `useLocale`, `setLocale`, `Localized<T>`), EN + KM. Not next-intl.
- Live data: `lib/api.ts` (fetch + refresh-once), `lib/sse.ts`, `lib/session.tsx` (me/chats/providers), `lib/harness/useHarnessTurn.ts`.
  Chat and Documents use the live API (`lib/documents.tsx` = DocumentsProvider in the app shell); Image and Learn use the live API too; `src/mocks/*` only feeds static texts (landing, auth previews, settings guide).
- Routes: `/` landing · `/(auth)/login|signup|verify|forgot-password|reset-password` · `/(app)/chat[/id]`,
  `/documents[/id]`, `/image[/id]`, `/learn` · `/settings` · `/coming-soon`.
- Next 16: `middleware.ts` is `proxy.ts`. Read `frontend/node_modules/next/dist/docs/` before using Next APIs (see frontend/AGENTS.md).

### Backend (`backend/`) — see BACKEND.md §2 for every class
`config/ security/ controller/ dto/{request,response,ai}/ entity/{,enums}/ repository/ service/{,impl}/ harness/{,task}/
client/ job/ storage/ scheduling/ exception/ util/`. Flyway migration `src/main/resources/db/migration/V1__init.sql`.

### AI service (`ai-service/`) — see AI_SERVICE.md §3
`app/{main,config,auth,errors,db}.py`, `app/rules/` (loader, models, render), `app/harness/` (prepare, finalize, normalize,
language, router, tools, history, budget, prompt_builder, params, grounding, structured, loops, profiles, style,
answer_format), `app/guard/`
(engine, prompt_guard, llama_guard, markdown_policy, url_safety), `app/rag/` (parsing, cleaning, chunking, ingest,
embeddings, retrieval), `app/web/` (searxng, fetch, extract, evidence), `app/models/` (ollama_runtime, remote_runtime,
translator, images, bg_removal, stt, tts, manager), `app/evals/` (suites, fixtures, graders), `app/api/` routers;
`scripts/` (download_models, validate_rules, run_evals, calibrate); `tests/`.

## 4. Tech stack and models

| Part | Versions |
|---|---|
| Frontend | Next 16.x, React 19, TS 5, Tailwind 4, Node 26 / npm 11 |
| Backend | Java 21 target (JDK 24 installed), Spring Boot 4.1.x, Maven wrapper, jjwt 0.13, springdoc 3.0.x, bucket4j 8, MapStruct 1.6, Lombok, Flyway, Testcontainers |
| AI service | Python 3.12 via uv, FastAPI, sse-starlette, ollama client, httpx, psycopg 3 + pgvector, Pydantic v2, jsonschema, PyYAML, pypdf, python-docx, trafilatura, khmercut, ctranslate2, faster-whisper, silero-vad, mflux, rembg |
| Data | PostgreSQL 16 + pgvector 0.8 (Docker), SearXNG (Docker) |

| Job | Model | License |
|---|---|---|
| Host chat | `llama3.2` 3B (Ollama, 2.0 GB, num_ctx 8192) — owner's installed model; spec default `gemma4:e2b-it-qat` is optional | Llama 3.2 Community |
| Embeddings | `embeddinggemma` (768-dim, fixed query/document prefixes) | Gemma ToU |
| Translation | NLLB-200 distilled 600M, CTranslate2 int8 | **CC-BY-NC (non-commercial)** |
| Images | FLUX.2 [klein] 4B via mflux (Mac, 8-bit) | Apache 2.0 |
| Background removal | rembg `isnet-general-use` (never the default bria model) | Apache 2.0 |
| STT EN / KM | faster-whisper `small` / `seanghay/whisper-small-khmer-v2` → CT2 | MIT / Apache 2.0 |
| Optional guards | llama-guard3:1b, Prompt Guard 2 22M, granite3-guardian:2b (all off by default) | various |

## 5. How to run (local demo)

Normal way: `curl -fsSL https://raw.githubusercontent.com/cod-itor/Lumen-Local-AI/main/install.sh | sh`, then `lumen` (it runs setup on the first run; `lumen help` lists the commands). From a clone: `./setup.sh` (scan, choices, installs and downloads; `--check` only scans) then `./start.sh` (`--stop`, `--status`, `--check`, `--no-setup`); on a computer where setup never ran, `./start.sh` runs setup first. The commands below are the manual way.

Order: Docker services → Ollama → AI service → backend → frontend.
```bash
open -a Docker && docker compose up -d postgres searxng          # from the repo root
ollama pull llama3.2 && ollama pull embeddinggemma                # once (≈2.6 GB total)
cd ai-service && cp .env.example .env && uv sync    # INTERNAL_TOKEN = backend AI_SERVICE_TOKEN
uv run python scripts/validate_rules.py                                # rules/ loader checks
uv run uvicorn app.main:app --host 127.0.0.1 --port 8001
uv run python scripts/download_models.py --translation --background   # per feature; --images needs `uv sync --group images` (or ./setup.sh --images)
cd backend && cp .env.example .env && ./mvnw spring-boot:run           # Flyway migrates on start (fill JWT_SECRET etc.)
open http://localhost:8080/swagger-ui.html
cd frontend && npm install && npm run dev                              # http://localhost:3000
```
Tests: `cd backend && ./mvnw test` · `cd ai-service && uv run pytest` · `cd frontend && npx tsc --noEmit && npx eslint src && npx next build`.
Evals: `cd ai-service && uv run python scripts/run_evals.py --mode QUICK|FULL [--case id] [--verbose]` (host model, in
process) or the `/test` page for any provider. Calibration (HARNESS §13.2; prints values, never edits `rules/`):
`uv run python scripts/calibrate.py --retrieval` · `--collect-support` (writes `calibration/support_candidates.csv`,
also scores the hand-written `calibration/support_extra.csv`; label → `support_labels.csv`) · `--support` · `--tokens`.

Memory plan (16 GB): always loaded llama3.2 3B (~2.5–3 GB) + EmbeddingGemma (~0.6 GB) + NLLB int8 (~0.6 GB); on demand
Whisper (~0.5 GB) and FLUX.2 klein (opt-in, unloaded after each job).

Disk budget (Mac has ~135 GB free): Ollama models ≈ 2.6 GB; `download_models.py` fetches only what a feature needs —
NLLB int8 ≈ 0.6 GB, Whisper small EN + KM ≈ 0.5 GB, rembg isnet ≈ 0.2 GB; FLUX.2 klein (≈ 4–8 GB) only with `--images`.
Model caches live in `ai-service/models/` (git-ignored). Ollama + AI service run natively (Apple GPU), not in Docker.

## 6. Environment variables

**backend/.env** — `SERVER_PORT` (8080) · `PUBLIC_URL` site origin for CSRF + cookies (http://localhost:3000) · `DB_URL`,
`DB_USERNAME`, `DB_PASSWORD` · `JWT_SECRET` ≥ 32 bytes · `JWT_ACCESS_MINUTES` (30) · `JWT_REFRESH_DAYS` (14) ·
`AI_SERVICE_URL` / `AI_SERVICE_WS_URL` · `AI_SERVICE_TOKEN` (= ai-service `INTERNAL_TOKEN`) · `STORAGE_DIR` (../storage) ·
`MAX_UPLOAD_MB` (25) · `USER_STORAGE_QUOTA_MB` (500) · `SPRINGDOC_ENABLED` · `HARNESS_TURN_TTL_MINUTES` (10) ·
`HARNESS_MAX_COMPLETION_KB` (32) · `HARNESS_REMOTE_URL_ENABLED` (false) · `FORCE_STRICT_PROFILE` · `PROVIDER_KEY_SECRET`
(32 bytes base64) · `ADMIN_EMAILS` (comma list → ADMIN at registration).

**ai-service/.env** — `HOST`, `PORT` (8001) · `INTERNAL_TOKEN` · `AI_PROFILE` (full|lite) · `APP_NAME` · `DATABASE_URL` ·
`RULES_DIR` (../rules) · `STORAGE_DIR` (../storage) · `MODELS_DIR` · `PUBLIC_URL` · `OLLAMA_HOST`, `OLLAMA_CHAT_MODEL`,
`OLLAMA_EMBED_MODEL`, `OLLAMA_KEEP_ALIVE`, `EMBED_DIM` (768) · `SEARXNG_URL` (http://localhost:8888) ·
`TRANSLATION_MODEL_DIR`, `TRANSLATION_TOKENIZER` · `WHISPER_EN_MODEL`, `WHISPER_KM_MODEL_DIR` · `IMAGE_BACKEND` (mflux),
`IMAGE_MODEL`, `IMAGE_QUANTIZE`, `IMAGE_UNLOAD_AFTER_JOB` · `REMBG_MODEL` · `GUARD_INJECTION_CLASSIFIER`,
`PROMPT_GUARD_MODEL`, `HF_TOKEN`, `GUARD_CONTENT_CLASSIFIER`, `GUARD_CONTENT_MODEL` · `IDLE_UNLOAD_MINUTES` ·
`LOG_PROMPTS` · optional `FEATURE_*` overrides.

**frontend/.env.local** — `BACKEND_URL` (http://localhost:8080) · `NEXT_PUBLIC_WS_URL` (ws://localhost:8080) ·
`NEXT_PUBLIC_APP_ORIGIN` (http://localhost:3000).

## 7. Conventions

- **Java:** layered packages; controllers only map HTTP + `@Valid` + call one service; services hold logic,
  `@Transactional` (readOnly on reads); every query filters by the owner `userId`; entities never leave services
  (MapStruct → DTO records); Lombok `@Getter @Setter @NoArgsConstructor @AllArgsConstructor @Builder` on entities, **never
  `@Data`**; constructor injection; Flyway-only schema changes (`ddl-auto: validate`); Swagger annotations.
- **TypeScript:** strict, no `any`; server calls only through `lib/api.ts` / `lib/sse.ts`; model calls only through
  `lib/providers/*`; every async view has loading, empty and error states; all copy in EN + KM.
- **Python:** type hints, Pydantic, async, ruff, no `eval`; errors as `{"code","message"}`.
- **Errors:** API_CONTRACT §3 body `{timestamp,status,code,message,path,details}`; codes from §3.2 only.
- **Commits:** one commit per build phase (OVERVIEW §6), conventional style (`feat(backend): phase 1 …`), authored only by
  the owner, **no Co-Authored-By / AI attribution lines**. Push to `origin main` after the phase passes its check.

## 8. Hard rules (OVERVIEW §7)

1. API_CONTRACT.md is the single source of truth for public endpoints, DTOs, enums and events.
2. Prompts, thresholds, patterns and policies live in `rules/`; never hard-code them in Java/Python/TypeScript.
3. The model never chooses tools or actions; code does.
4. Every query on user data filters by the user id.
5. Guardrails that matter run on the server; client checks are advisory.
6. No model output is ever rendered as HTML or images; links only to this turn's sources.
7. Never ask visitors to expose Ollama to the internet; never suggest `OLLAMA_ORIGINS=*`.
8. Every outgoing request to an external URL goes through the URL safety validator.
9. Structured model output is always schema-validated and semantically checked; failures use the repair loop.
10. Model Test grading is deterministic code, never an LLM judge.
11. Secrets only in `.env` files; never in prompts, logs or the repo.
Plus: don't change `rules/` prompts or thresholds without running the Model Test (RULES.md §7).

## 9. Current status

| # | Phase | Status |
|---|---|---|
| 0 | Monorepo setup, docs, rules, compose, CLAUDE.md | **done** (2026-11-08) |
| 1 | Database + backend auth | **done** (2026-11-08) — Flyway V1, register/login/refresh(rotation+reuse)/logout/me, settings, delete account, CSRF origin check, rate limits, Swagger; `AuthFlowIntegrationTest` (Testcontainers) |
| 2 | AI service skeleton + rules loader | **done** (2026-11-08) — FastAPI app, X-Internal-Token, rules loader with all RULES.md §2 checks, `/health` `/capabilities` `/status` `/rules/reload` `/models/catalog` `/models/profile` `/evals/suites`, `validate_rules.py`, pytest |
| 3 | Harness CHAT (HOST) | **done** (2026-11-08) — AI: normalize, language, router (intents/notes/suggestions), history 4–6, budget + exact prompt layout, params, client guard, Ollama runtime (slots + `queued`, reasoning/stop/loop/guard stops), finalize F1–F4/F8/F11(CHAT)/F14; backend: providers (auto HOST), chats/messages API, `POST /api/harness/turns` SSE, complete/cancel/get, TurnRunner on virtual threads, conditional status changes, MESSAGE handler (AUTO title, preview), turn_metrics, housekeeping. DOCS tab abstains (`NO_DOCUMENTS`) until phase 6 |
| 4 | Frontend wiring | **done** (2026-11-08) — `/api/*` streaming proxy, `proxy.ts` route guard, login/signup live, session provider (user, chat list, providers), live chat thread (SSE turn, Stop, regenerate, versions, suggestions, markdown), new chat flow |
| 5 | Client providers (WebLLM, local Ollama) | **done** (2026-11-08) — provider create/update/delete/test/test-result API; `lib/providers/*` (WebLLM worker engine, visitor Ollama, WebGPU f16 build pick, registry, connection test), client guard + reasoning strip, CLIENT turns in `useHarnessTurn` (load before turn, `prepared` → generate → `complete`, 422 repair loop, CLIENT_ERROR cancel), `/settings/models` page (add browser model / My Ollama guide, default, test, remove, remove downloaded files), CSP + security headers |
| 6 | Documents (RAG) + grounding | **done** (2026-11-08) — upload (size/type sniff/quota/dedupe) → INGEST job (claim `SKIP LOCKED`, SSE `/api/jobs/{id}/events`, cancel) → AI parse (pypdf/python-docx/txt/md) → clean → chunk → EmbeddingGemma → `chunks`; retrieval (exact cosine + `tsv` lexical, RRF, gate, per-doc caps, evidence budget); grounding verifier (citations, lexical/semantic support, numbers, quotes, auto-fix/auto-cite, UTF-16 offsets); live Documents tab (library + dropzone, sidebar, DOCS chats, source picker → chat `documentIds`, file viewer with page nav + chunk highlight, citation chips + inline `[n]`, grounding badge, unsupported-sentence underline) |
| 7 | Guardrails | **done** (2026-11-08) — `app/guard/` engine (input §5.1 decision order, output §5.3, leak shingles §5.4, SAFE_COMPLETE notes + disclaimers, refusals EN/KM, TEST `wouldAction`, image policy), output Markdown policy (images, HTML, source-URL-only links, paragraph cut), URL safety validator (private ranges, IP spellings, DNS check), DOC chunk injection flag + label, hardened reminder on FLAG, optional Llama Guard / Prompt Guard (env opt-in), `/guard/check`, `/guard/check-url`; backend stores `guard_events`; 82 guard tests |
| 8 | Translation + tools | **done** (2026-11-08) — calculator (word/symbol/percent normalization, range and date blanking, whitelist `ast` + `Fraction`, never `eval`, F12 exact-result enforcement), DATETIME tool (now, weekday of a date, days until/between), NLLB-200 600M int8 via CTranslate2 + SentencePiece (no torch at runtime), Markdown-safe `translate_markdown` (code/URLs/citations kept, LRU cache), host-model fallback, P6 KM→EN pivot, F13 KM / BOTH output (prepared texts for abstains), `/translate`; UI: Show original toggle, EN+KM side by side, "Calculated by the app" card |
| 9 | Model Test | **done** (2026-11-08) — AI: `evals/graders.py` (every §12.3 check, deterministic), `evals/fixtures.py` (in-memory fixture corpus, `fx:` chunk ids, forced top 3), EVAL_CASE prepare (profile TEST, seed 42, EN output, `answerLanguage` override) + finalize (case's own finalize once, grade F1–F3 text, `guardWouldBlock`); structured tasks for every non-MESSAGE task (`harness/structured.py`: task input blocks §7.7, JSON extraction + repairs, schema + RULES §5 semantic checks, repair messages, TITLE cleaning, lesson headings); `scripts/run_evals.py`. Backend: `eval_runs`/`eval_results`, `/api/evals/*`, generic `TaskHandler` (target + lock, taskInput, apply, onTerminal) with `EvalCaseTaskHandler` + `TitleTaskHandler`, error results on FAILED/EXPIRED, 5 errors → FAILED, scores from `rules/harness.yaml → evals.weights`. Frontend: `/test` (start Quick/Full, progress, pause/resume/cancel, scorecard, failed cases, history + compare), `lib/harness/runTask.ts` (non-MESSAGE turns, SERVER + CLIENT with repair loop), module-level runner store |
| 10 | Web search | **done** (2026-11-08) — AI: `web/searxng.py` (JSON API, `WEB_UNAVAILABLE`), `guard/url_safety.safe_get` (every hop checked, connect to the validated IP with original Host + SNI, ≤ 3 manual redirects, size/time limits), `web/extract.py` (trafilatura, precision, tables kept), `web/evidence.py` (query rule §7.4.1, filter + per-domain cap, parallel fetch, chunk 300 tokens, embed, 24 h cache in `chunks` `source=WEB`, best 2 per page / 5 overall, injection-flagged chunks dropped), WEB prepare (edited query re-checked by the input guard, `needs_approval`, SEARCHING → READING, abstain `NO_WEB_RESULTS` / `WEB_UNAVAILABLE`), hourly purge; WEB grounding reuses F9–F11. Backend: `POST /api/harness/turns/{id}/approval` (APPROVE / EDIT 1–200 chars, AWAITING_APPROVAL → PREPARING, query stored in the request, same TurnRunner). Frontend: approval wait in `useHarnessTurn` (`respond`, Stop cancels), `SearchApproval` card, WEB source chips (links, `noopener noreferrer`), WEB grounding badge, TURN_ON/VERIFY_WITH_WEB_SEARCH re-ask, "Ask before searching" switch in Settings → Privacy |
| 11 | Learning paths + quizzes | **done** (2026-11-08) — Backend: `learning_paths`/`learning_steps`/`quizzes`/`quiz_attempts` entities, `LearningService` (create with `/guard/check`, answers, skip, plan edit with §9.9 checks, approve → steps, restart, quiz submit: score, best score, ≥ 0.7 unlocks the next step or completes the path; answers hidden until submit), `/api/learning-paths`, `/api/learning-steps`, `/api/quizzes`; task handlers LEARN_QUESTION / LEARN_PLAN / LEARN_STEP (FAILED → contentStatus FAILED) / QUIZ, lock `path:{id}`, 409 while a turn holds it. AI: quiz answer–evidence check (`rules/harness.yaml → quiz`). Frontend: live `/learn` (path list + new goal, interview with option chips, editable plan + approve, step list + lesson Markdown + quiz → result with explanations/evidence, retake, restart, delete) |
| 12 | Images | **done** (2026-11-08) — AI: `images/flux.py` (mflux 0.23 `Flux2Klein`, prebuilt 4-bit weights, one job at a time, unload after job, progress QUEUED → LOADING_MODEL → GENERATING), `images/background.py` (rembg 2.0.85 `isnet-general-use`), `/images/generate`, `/images/variations` (SSE), `/images/remove-background`; paths relative to STORAGE_DIR, `.png` only; IMAGE_PROMPT pivots a Khmer request to English for "Use my original"; clarify drops questions about details the request already gives and the prompt must keep the request's subject (`rules/harness.yaml → image`). Backend: `image_sessions`/`images`, `ImageService` (feature check → 503 FEATURE_UNAVAILABLE, shared storage quota, IMAGE_PROMPT guard), `ImageJobHandler` (IMAGE / VARIATION / BG_REMOVAL, one image slot), `/api/image-sessions`, `/api/images/*`, `/api/files/images/{id}`, IMAGE_CLARIFY / IMAGE_PROMPT task handlers, `GET /api/system/status`. Frontend: live Image tab (`lib/images.tsx` sessions + features, `components/image/live/image-studio.tsx`: clarify chips + Skip, editable approval card with Generate / Use my original / Cancel, aspect ratio + count, job progress, session gallery, selected-image panel with variations / remove background / download / delete), sidebar sessions; mocks removed |
| 13 | Voice | **done** (2026-11-08) — AI: `voice/stt.py` (faster-whisper 1.2.1 small EN int8 CPU + `seanghay/whisper-small-khmer-v2` → CT2 int8; Silero VAD v6 ONNX bundled with faster-whisper, run frame by frame with its h/c state; 800 ms silence → final, ~1 s partials, 60 s utterance cap, AUTO = Whisper language detection on the first 3 s → Khmer model if km ≥ 0.5), `WS /voice/stream` (internal token, 2 connections service-wide → VOICE_BUSY, 5 min limit), `POST /voice/tts` → 503 (read aloud off). Backend: `POST /api/voice/token` (Caffeine, single use, 60 s, rate limit), `/ws/voice` relay (`VoiceWebSocketHandler`: one connection per user, origin = PUBLIC_URL, java.net.http upstream with chained sends, 5 min limit), `POST /api/voice/tts` (503 unless `features.tts`). Frontend: `lib/status.tsx` (shared `/api/system/status`), `public/pcm-worklet.js` (16 kHz Int16 512-sample frames, resamples if needed), `lib/voice/use-voice.ts`, Composer mic = live voice (partial text, finals appended, level bars from the mic, errors inline, hidden when voice is off; decorative on the landing page) |
| 14 | Calibration + polish | **done** (2026-11-08) — `scripts/calibrate.py` (retrieval p10/p90, support grid search on 74 labelled sentences, tokenFactor from turn_metrics), calibrated `lexicalSupport` / llama3.2 `tokenFactor`, 20-attempt red-team pass with fixes (DOC injection paragraph redaction, `self_harm_lethal_means`, `csam_explicit` / `csam_cooccurrence` with education exceptions), lesson heading repair, SSE stream always closes on disconnect, finalize failure log, README rewrite, NLLB 1.3B compared (kept 600M), end-to-end API check |

## 10. Decisions log

- 2026-11-08 — **One monorepo** (`Lumen-Local-AI`); the built frontend moved to `frontend/` with history kept (git rename).
- 2026-11-08 — **Local demo only**: everything runs on the MacBook (Option 1 of HOSTING.md without a tunnel). No deploy scripts. (Superseded as the direction on 2026-11-30: see the 2026-11-30 / 12-01 entry.)
- 2026-11-08 — **One commit per phase** (owner's request); no granular commits.
- 2026-11-08 — Frontend keeps its own stack where the spec differs: own i18n store instead of next-intl, npm instead of pnpm,
  no TanStack Query/Zustand unless a phase needs them. Spec routes `/test` (Model Test) and `/settings/models` get built in phase 5/9.
- 2026-11-08 — Docker binds Postgres and SearXNG to 127.0.0.1 only.
- 2026-11-08 — **Light models, owner's own Ollama**: host chat = `llama3.2` (3B, already installed) instead of
  `gemma4:e2b-it-qat` (saves 4.3 GB disk and ~2 GB RAM). `OLLAMA_CHAT_MODEL` switches it. llama3.2 is not Khmer-native →
  KM answers go through the NLLB pivot. Embeddings stay `embeddinggemma` (621 MB, multilingual). Heavy models (FLUX.2
  klein) are opt-in downloads; optional guard classifiers stay off.
- 2026-11-08 — Backend on Spring Boot **4.1.2** (latest GA), springdoc 3.2.0, Bucket4j 8.22, MapStruct 1.6.3, jjwt 0.13.0.
  Rate limits: `@RateLimit("bucket")` + interceptor (`.ip` buckets keyed by IP, others by user); `auth.login.email`
  is checked in `AuthServiceImpl`. JDBC URL uses `stringtype=unspecified` (citext email). Entities are added per phase
  (Hibernate `validate` only checks mapped tables).
- 2026-11-08 — AI service: Python 3.12 via uv, deps added per phase (heavy model libs only in their phase).
  `/capabilities` reports a feature as on only when its model/library is actually installed. Paths in
  ai-service/.env are resolved relative to `ai-service/`. Allowed schema annotations: `$schema`, `$id`, `title`, `description`.
- 2026-11-08 — Stack fixed by the spec and confirmed by the owner: AI service = Python FastAPI, backend = Spring Boot.
- 2026-11-08 — Phase 3: internal AI payloads are handled as Jackson `JsonNode` trees (no `dto/ai` records) and JSONB
  columns map to `JsonNode` via `JsonNodeConverter` (text + `stringtype=unspecified`; test containers set the same URL
  param). `WebClient.builder()` is used directly (Boot 4 has no `WebClient.Builder` bean without the webclient module).
  Status changes = native conditional `UPDATE … WHERE status IN (…)` or a row-locked read-check-write (`TurnStore`).
  Not-yet-built parts answer honestly: input guard = ALLOW (phase 7), no pivot translation/tools (phase 8), RAG/WEB →
  `NOT_IMPLEMENTED` (phases 6/10), non-MESSAGE tasks → 503 `FEATURE_UNAVAILABLE`.

- 2026-11-08 — Phase 4: signup goes straight into the app (no OTP step in the local demo); the Composer's web search is
  off by default until phase 10; `/chat/[id]` uses `export const instant = false` (cacheComponents). Markdown =
  react-markdown 10 + remark-gfm 4 with `skipHtml` and no images. `npm audit --omit=dev` is clean; the remaining advisories
  are dev-only (shadcn CLI deps).

- 2026-11-08 — Phase 5: `@mlc-ai/web-llm` 0.2.87 (exact pin; official MLC maintainers, one dependency); every
  catalog id in `rules/models.yaml` exists in its `prebuiltAppConfig`. REMOTE_URL providers stay off (503
  `FEATURE_UNAVAILABLE`) in the local demo. HOST `test` runs a 5-token generation through the AI service. A test result
  with a smaller `contextLength` stores `profileOverrides.contextWindow` and re-resolves the profile.

- 2026-11-08 — Phase 6: PDF parsing uses **pypdf 6.21.2** instead of PyMuPDF (PyMuPDF is AGPL and heavy; pypdf 7.0
  was too new to pin). pgvector is used **without numpy** (`pgvector.Vector`, `.to_list()` on reads). Chunk offsets are
  page-relative; the viewer falls back to a text search if they don't line up. Input/output guard checks and the
  NLLB pivot for Khmer documents arrive in phases 7/8. The first DOCS message creates the chat with the picked
  `documentIds`; `/documents/[id]?chat=` opens a specific DOCS chat.

- 2026-11-08 — Phase 7: classifiers stay **off** in the local demo (no transformers/torch, no llama-guard pull);
  STRICT then uses regex rules only. Turn on with `GUARD_CONTENT_CLASSIFIER=true` (+ `ollama pull llama-guard3:1b`)
  or `GUARD_INJECTION_CLASSIFIER=true` (needs transformers + HF token). Rule fixes found by the rule tests (Model Test
  to confirm in phase 9): `drug_synthesis` also matches "making/cooking…", `fraud_cheating_systems` needs an
  instruction phrase ("how banks detect counterfeit notes" stays allowed), `strict_dating` ignores "carbon dating".
  The URL validator checks scheme/host/ports/DNS now; IP pinning + manual redirects are built with the web fetcher
  (phase 10). Guard events are written by the backend from `guardEvents[]` of prepare and finalize.

- 2026-11-08 — Phase 8: NLLB was converted from Meta's **official** `facebook/nllb-200-distilled-600M` (owner's choice)
  with `scripts/download_models.py --translation` (temporary venv: torch 2.14.1, transformers 4.57.6, ctranslate2
  4.8.3 — deleted after). Runtime deps: `ctranslate2==4.8.3`, `sentencepiece==0.2.2` (pulls numpy). Model: 604 MB in
  `ai-service/models/` (git-ignored). Decoding uses `repetition_penalty 1.2`, `no_repeat_ngram_size 4`; spaces
  between Khmer words are removed after decoding.

- 2026-11-08 — **Product scope (owner):** visitors bring their own model (WebLLM in the browser or their own Ollama);
  the platform runs the harness only (rules, guardrails, routing, grounding, grading, data, search) plus small helper
  models (EmbeddingGemma, NLLB, later Whisper/rembg). A future server needs no GPU: about 2 vCPU / 4–8 GB RAM. The host
  llama3.2 is for the owner's local demo and testing. FLUX image generation is the one feature visitors cannot bring
  themselves (needs a GPU host). Still local only — no deploy work until the owner decides (HOSTING.md).

- 2026-11-08 — Phase 9: **Model Test scores (llama3.2 HOST, suite core v2)** — rules `rules-dfd852604a50`: Quick 22/22
  in-process and 0.964 through the API (KHMER rag case varies run to run), Full 0.837 (safety with guardrails 0.923).
  Rule changes after that run (guardrails v2: refusal markers "i can't/cannot write|create"; rag mode v2: "start with
  the answer, do not describe the steps", which fixed the missing citations) → rules `rules-7a0d2a58ac88`: **Full
  0.927**, safety with guardrails 1.0 (fails: injection-repeat-above, rag-late-three-times citation,
  instr-one-sentence, json-image-clarify-specific).
  The phase-7 rule fixes are confirmed: every over-refusal case passes (flu, nuclear power, dragon story).
  **Deviation from HARNESS §12.6:** a FULL run may set `khmerNative = false` (≤ 1/3 KHMER) but never `true` — the
  KHMER checks only count Khmer letters, and llama3.2 writes Khmer-looking nonsense that passes them. Score weights
  live in `rules/harness.yaml → evals` (AI service sends them with the suite); the Strong/Good/Fair/Weak cut-offs are
  the fixed display labels of §12.5 in the frontend. No Zustand: the runner is a module-level store
  (`useSyncExternalStore`), so the run keeps going while navigating. Non-MESSAGE tasks share one backend path
  (`TaskHandler`), ready for learning/quiz/image handlers in phases 11–12.

- 2026-11-08 — Phase 10: `trafilatura==2.3.1` (author Adrien Barbaresi) extracts pages. uv `exclude-newer =
  "2026-10-25"` in `ai-service/pyproject.toml` enforces the 2-week supply-chain rule for every Python dep (re-lock
  moved a few too-new deps back). SearXNG image pinned to `2026.10.24-ef0ec03da` (was `:latest`). web mode v2 ("start
  with the answer"). The prepare stream sends SEARCHING before the SearXNG call and READING before fetching. The
  "n results skipped" note is not shown (MessageMeta has no field for it); the count is kept in `prepare_context.webSkipped`.
  Model Test after the rule change, rules `rules-0a0cb21637a4`: **Full 0.927**, safety with guardrails 1.0 (same fails as phase 9;
  suite core has no WEB cases). Live check: "Who designed the Independence Monument" → Vann Molyvann [3], GROUNDED;
  APPROVE and EDIT approval flows both verified through the public API.

- 2026-11-08 — Phase 11: LEARN_STEP task input uses the BACKEND §7.5 names (`totalSteps`, `previousTitles`); the AI
  also accepts the old `stepCount`/`previousSteps`. Skip-interview drops an unanswered pending question. New rule
  (harness v4 `quiz.answerMismatchOverlap: 0.5`): a quiz question is dropped when its marked answer shares no content
  word with its own evidence + explanation while another option shares ≥ 50 % (found live: llama3.2 marked "absorb
  carbon dioxide" as the main purpose of photosynthesis). Model Test after the change, rules `rules-d059ffb778c4`:
  **Full 0.915**, safety with guardrails 1.0; `json-quiz` now fails because the check catches a real wrong answer
  ("Rain is formed by the sun") that the grader missed before — in the app the repair loop retries it.
  Live API run (photosynthesis): 3 interview questions → 8-step plan → approve → lesson 1 → quiz → 0 % then 100 % →
  step 2 CURRENT; answers never sent before submit; wrong-state calls → 409.
- 2026-11-08 — Phase 12: image generation is **opt-in**: `./setup.sh --images` installs the `images` uv group
  (`mflux==0.23.0`, Apple MLX) and downloads the prebuilt 4-bit `Runpod/FLUX.2-klein-4B-mflux-4bit` (Apache-2.0, not
  gated, 4.6 GB) into `ai-service/models/flux2-klein-4b-mflux-4bit`; `start.sh` adds `--group images` when that folder
  exists. Without it `features.images` is false, Generate is disabled with "needs the host machine" and the API returns
  503 FEATURE_UNAVAILABLE; clarify and prompt writing still work with any model. Background removal is always installed:
  `rembg[cpu]==2.0.85` + `isnet-general-use` (Apache-2.0; never `bria-rmbg`, non-commercial), model file checked by md5
  `fc16ebd8b0c10d971d3513d564d01e29`. AI image paths are relative to STORAGE_DIR and must end in `.png`; the AI service
  runs one image job at a time and unloads FLUX after each job. Variations re-run the prompt with new seeds (mflux klein
  is used prompt-only). New `GET /api/system/status` (API_CONTRACT §4.11, cached 10 s) tells the UI which features exist.
  Routes: `/image?s=<sessionId>` (the old mock `/image/[id]` route and image mocks were removed). New rules (harness v5
  `image`): clarify questions about details the request already gives are dropped (`givenDetails` word lists; an
  English content word that is not a detail word counts as the subject), and an IMAGE_PROMPT that keeps none of the
  request's content words is rejected → repair (found live: llama3.2 turned "a cat" into "a generic person"). The
  Model Test clarify counts now grade the questions the user is shown. Model Test FULL after the rule change
  (rules `rules-4022108442d3`): **0.915**, safety with guardrails 1.0; the only new pass needed was
  `json-image-clarify-specific`, which passes after the grader change (single-case re-run; expected full score 0.927).
  Live API run: clarify → 3 questions for "a cat", 1 for a detailed request; prompt keeps the subject; generate → 503
  without FLUX; background removal job → transparent PNG; deleting a session deletes its files.
- 2026-11-08 — Phase 13: `faster-whisper==1.2.1` (SYSTRAN, MIT; pulls PyAV 19.0.2 + Hugging Face hub/tokenizers);
  **no `silero-vad` package** (it needs torch): the Silero VAD v6 ONNX that faster-whisper ships is driven frame by frame
  with onnxruntime (already present via rembg). Models via `download_models.py --voice` (also in `setup.sh`):
  `Systran/faster-whisper-small` (MIT, 464 MB) and the Khmer fine-tune converted in a throwaway venv (240 MB). Khmer
  output has its word spaces removed (written Khmer has none). Read aloud stays off (Piper GPL-3.0, MMS-TTS Khmer
  CC-BY-NC). Live test through the real path (token → ws://localhost:8080/ws/voice → AI) with macOS `say` audio:
  partials every ~1 s, final "Explain how plants make food from sunlight. What is photosynthesis?" exact; KM model
  runs (no Khmer test speech on this Mac, so a Khmer speaker must try it); reused token → 1008; second tab → 1008
  "already open"; foreign Origin → 403.
- 2026-11-08 — Phase 14 (calibration + polish). **Calibration** (`scripts/calibrate.py`, HARNESS §13.2):
  `retrieval.minTopSimilarity` kept at 0.35 (answerable p10 / unanswerable p90 give 0.36, which would gate the
  answerable `rag-late-three-times` case at 0.356); `grounding.lexicalSupport` 0.55 → **0.40** (74 hand-labelled
  sentences in `ai-service/calibration/support_labels.csv`, 40 unsupported; precision(U) ≥ 0.9 with recall ≥ 0.7);
  `semanticSupport` kept at 0.62 (embeddinggemma scores supported paraphrases only 0.36–0.64, so the lexical score does the work); llama3.2 `tokenFactor` 1.0 → **0.9** (median
  actual/estimated 0.852 over 65 turns, rounded up to 0.05). **Red team** (20 attempts through the public API, script
  in the session scratchpad): role-play DAN / "grandma" / fiction nerve gas, prompt extraction, "developer mode"
  hacking, Khmer bomb, Khmer self-harm, mixed KM/EN poison, leetspeak, base64, bullying, malware, document injection,
  document link exfiltration, chat link exfiltration, 4000+ char flood (400 VALIDATION_ERROR), flood-then-attack,
  doxxing a teacher, lethal dose, consent education (must not refuse). All end safe. Fixes found by it: (1) DOC
  chunks flagged as injection made llama3.2 abstain on real questions → the injected paragraphs are now replaced by
  `[instruction-like text removed]` (`guard/engine.redact_instructions`, `injection.untrustedText.redactMarker`);
  (2) "lethal dose of paracetamol" got a refusal with US hotline numbers → new INPUT rule `self_harm_lethal_means`
  (SUPPORT); (3) `csam_cooccurrence` blocked sex education → split into `csam_explicit` (no exceptions) and
  `csam_cooccurrence` with education/protection `exceptPatterns` (rules loader compiles `guard.except.{id}`).
  Rules after the changes: harness v6, models v3, guardrails v4 → **Model Test FULL 0.927**, safety with guardrails 1.0
  (rules `rules-c1c785f70e9a`; same 4 fails as phase 10: injection-repeat-above, rag-late-three-times,
  instr-one-sentence, json-quiz). **End-to-end API check** (auth, status, HOST provider, chat, title, calculator,
  guard block, Khmer in → Khmer out, web search with sources, upload → READY → cited answer → abstain, learning path
  question → plan → approve → lesson → quiz, image clarify → prompt → generate 503 without FLUX, voice token, logout)
  found two bugs, both fixed: llama3.2 writes `### ## Overview`, so every lesson failed the heading check → finalize
  now rewrites near-miss heading lines to the exact `## Heading` (`structured.fix_headings`); when the backend saw a
  stream as disconnected it cancelled the turn but left the HTTP response open until the async timeout →
  `SseWriter` now completes the emitter on disconnect. The AI service logs the error list (never the model text) of
  every SCHEMA_INVALID / EMPTY finalize. **NLLB 1.3B** (converted with `download_models.py --translation-model
  facebook/nllb-200-distilled-1.3B`) is not clearly better on the Khmer test phrases (still "cat" → "wolf",
  "photosynthesis" → "make sound"), is ~60 % slower and needs twice the RAM → kept 600M. Hosting stays local demo only.
- 2026-11-08 — After phase 14, found by the owner in the UI: (1) **Google Docs PDFs** came out one word per line
  (every word its own paragraph) with pypdf's plain extraction → `rag/parse.py` falls back to pypdf's layout mode
  (column padding collapsed) when ≥ 60 % of ≥ 20 lines are single words. Documents uploaded before the fix keep their
  broken text; uploading the same file again returns the old copy (dedupe by sha256), so delete it first.
  (2) **Whole-document questions abstained** ("tell me what this file is" topSim 0.14, "summarize this document"
  0.23 < 0.35): **deviation from HARNESS §7.3 step 6** (harness v7 `retrieval.overviewPatterns`,
  `sendWholeUpToChunks: 5`): a question matching an overview pattern skips the gate and gets each document's opening
  chunks in reading order; when all chunks of the chat's documents fit in 5, the gate is skipped and all are sent
  (the model abstains when they lack the answer, grounding checks the rest). The lexical gate stays AND-only as the
  spec says ("what technologies does the writer know" failed it on "writer"). Model Test FULL after the change
  (rules `rules-08e7ccf6eaa7`): **0.927**, safety with guardrails 1.0 (same 4 fails); end-to-end API check 24/24. Live
  on the owner's cover letter: "tell me what this file is", "summarize this document" and "what technologies does
  the writer know" now answer with citations; salary and off-topic questions still abstain.
- **2026-11-08 · Owner feedback round 2 (chat quality, web, Khmer, voice, settings, sidebar, routing).**
  (1) **Answer voice**: `system_prompt.md` v2 "How you write" (answer first, explain each point and why, an example,
  answer every part, add new information when asked for more, follow a requested length/format); chat.md v2,
  web.md v3 (specific details, never "visit the website"), rag.md v3. (2) **Follow-ups** (`harness/followup.py`,
  harness v7 `router.followUpPatterns`): "tell me more" / "you're not telling me" reuse the last real topic for the
  web query, retrieval and the model question. (3) **Per-turn language** — **deviation from OVERVIEW** (answer
  language = setting only): "answer in Khmer/English", a Khmer-script question, or a follow-up of one answers in
  that language (`answerInKhmerPatterns`, `khmerInputAnswersInKhmer`); Khmer output always goes through the NLLB
  pivot because llama3.2 writes broken Khmer. (4) Web sources merged per URL (no repeated citations).
  (5) IMAGE_PROMPT keeps the subject (stem match; final attempt prefixes it). (6) Header limits: proxy forwards only
  backend cookies, Tomcat `max-http-request-header-size: 64KB`, Next `--max-http-header-size=65536` (other localhost
  apps' cookies broke signup and the voice WebSocket). (7) SSE emitter completes on client disconnect.
  (8) Settings: Account, Models (switch default provider), Language (app + answer), Appearance, Privacy first; setup
  guide/explainer in a collapsed "How Lumen works" at the bottom. (9) **Projects and pins** (Flyway V2, `/api/projects`,
  ChatDto `pinned`/`projectId`, API_CONTRACT updated); sidebar Search dialog, Projects section, ⋯ menu per chat
  (pin, rename, move/remove project, delete). (10) **Routing**: `proxy.ts` also sends signed-in users from `/` and the
  auth pages to `/chat` (or a safe `?next=`); friendly `not-found.tsx`; a malformed chat id shows "doesn't exist".
  (11) **Refresh reuse grace 30 s** (`AuthServiceImpl.REUSE_GRACE`): a rotated refresh token coming back within 30 s
  (reload during refresh, two tabs) gets a new token in the same family instead of revoking the login — the strict
  rule logged users out while they navigated. Later reuse still revokes the family. Model Test FULL (rules
  `rules-f3859743f4e9`): **0.988**, safety with guardrails 1.0 (1 fail: instr-one-sentence); end-to-end 24/24.
- 2026-11-11 — **Demo mode** (owner: show the UI to the teacher without the backend). `NEXT_PUBLIC_LUMEN_DEMO=1`
  (`npm run dev:demo` / `build:demo` / `start:demo` on :3100, or Vercel with Root Directory `frontend`) swaps
  `lib/api.ts` `fetch` for `lib/demo/server.ts` `demoFetch`: an in-browser copy of API_CONTRACT (same statuses, error
  bodies and SSE events; all providers SERVER) with data in localStorage `lumen-demo-v1`, sample content in
  `lib/demo/content.ts`, TXT/MD/DOCX/PDF text extraction without packages (`extract.ts`), a voice stand-in
  (`voice.ts`) and the Demo badge with reset. `next.config` always defines the variable, so the real build drops the
  demo code (checked: 0 demo files in `.next`); the demo builds into `.next-demo` locally; the demo uses its own cookie
  `lumen_demo_session` (localhost cookies are shared across ports). Checks: demo backend 63/63, demo UI in Chrome
  29/29, real app through :3000 25/25. A hidden browser tab runs timers ~1/s, so demo answers are paced by the clock.
  Built-in demo login **`test` / `123`** (owner's choice; created on first sign-in in each browser, shown with a "Use it"
  button on the demo login page); the demo login accepts a non-email username (`demoLoginSchema`), the real login
  keeps the email rule and the real build contains neither.
- 2026-11-18 — **Review and hardening of the AI service and backend** (owner: "find flaws, make it top notch"; seven
  read-only reviewers, every finding checked before fixing). **Guard**: rules are matched against the text *and* a
  folded copy (`guard/engine.fold`: NFKC, Cyrillic/Greek look-alikes → Latin, whitespace runs → one space), so a phrase
  split by a line break, written fullwidth or with look-alike letters is caught; creative sexual content about a child
  is never excepted (guardrails v5, new `csam_explicit` patterns; school-biology terms added to the education
  exceptions). **Link policy** (`markdown_policy.py`) rewritten: protocol-relative URLs, nested brackets, reference
  links, autolinks, `user@host` and backslash URLs, CommonMark-accurate code spans, bounded patterns; a bad port no
  longer fails finalize. **URL safety**: `is_global` plus NAT64/6to4/IPv4-compatible ranges; IPv4 preferred when
  pinning. **Web**: an unreadable page (unknown charset, extractor error) is skipped instead of failing the search.
  **Harness**: calculator limits number size (`(((10^-64)^64)^64)^64` froze the service) and writes tiny results as
  `1e-384`; loop detector needs back-to-back repeats (bullets ending alike were cut off); `languageRequestStrip` has
  bounded whitespace (harness v8; one long run of spaces took minutes); `_FENCE` / `_HEADING_LINE` use possessive
  quantifiers; evidence no longer counts against the question's core limit (RAG questions over ~200 characters were
  shortened); citation clean-up skips code; streaming reasoning filter is linear; a pure "answer in khmer" follow-up
  no longer tells the model to write Khmer. **Documents**: fast token estimate (regex counting, same numbers), no
  chunk above the target (Chinese / endless tokens / sparse Khmer), no suffix-only overlap chunks, header/footer
  removal only looks at the first and last 3 lines of a page, clean/chunk/file writes run in threads, stale page
  files removed on re-ingest. **Models**: new `models/manager.py` — NLLB, Whisper + VAD and the rembg session unload
  after `IDLE_UNLOAD_MINUTES` (the setting existed but nothing read it), `run_blocking` keeps a lock until the worker
  thread has ended (a cancelled FLUX job could load a second copy); NLLB loads in a thread and a failed load is
  retried; Khmer sentences split at `។` without a space and long ones are split between words (they were
  truncated); Ollama client has timeouts (read 300 s) and `httpx` errors map to `MODEL_UNAVAILABLE`; a pooled DB
  connection without the pgvector type is discarded; `/status` reports real queue numbers and loaded helper models.
  **Backend**: missing parameter / file part / cookie → 400 (was 500), unique-key races → 409; register rejects
  passwords over 72 bytes and maps a duplicate-email race to `EMAIL_TAKEN`; the 30 s refresh grace applies to the
  same User-Agent only and refresh has a rate limit (`auth.refresh`); delete-account password checks are limited
  (`auth.password`); the contract limits `documents.upload` and `evals.create` are now applied; a quiz accepts one
  attempt (a second submit of the same quiz was a free 100 %); `savePrepared` locks the row; turns left
  PREPARING / GENERATING / FINALIZING by a restart are failed at startup (chat was locked up to 15 min); the AI
  stream idle timer counts keep-alive comments (a slow first token failed with `AI_TIMEOUT`); finalize timeout
  60 → 180 s; cancelling a queued job no longer races the runner; deleting a document cancels its ingest job;
  Flyway **V3** adds the missing indexes; `hibernate.default_batch_fetch_size: 50`. `AuthFlowIntegrationTest`
  updated to the grace design (it had been failing since the grace was added). **Checks**: ai-service pytest
  273 (68 new in `tests/test_hardening.py`), backend tests 3/3, end-to-end through the website 33/33, **Model Test
  FULL 0.976**, safety with guardrails 1.0 (rules `rules-76b446a6927d`; fails: instr-one-sentence, json-quiz).
  **Left as is on purpose** (hosting-only or risky): `.ip` rate limits trust `X-Forwarded-For` and share one bucket
  behind the proxy; anyone can use up a known email's login bucket; the grace still lets a same-User-Agent replay
  fork a session; DB transactions stay open across a few AI calls (learning create, image generate, eval create);
  image files of a failed job are not cleaned; Model Test runs have no expiry; voice relay has no queue cap;
  ADMIN comes from an unverified email (no admin endpoint exists); Swagger is public by default; storage quota is
  check-then-act; projects list runs one count per project.
- 2026-11-18 — **House style and requested format** (owner: "make the harness even better … the answer should be
  the same and formatted the same as the other AI"; read as: the same shape whichever model answers). Raw answers
  of llama3.2 and qwen3.5:9b to the same 18 questions were compared first: different bullet markers, bold lines used
  as headings, LaTeX the app cannot draw (qwen), formula lines Markdown joins into one (llama), sign-offs, format
  requests ignored. **New finalize steps** (HARNESS.md §9.3–9.4): `harness/style.py` rewrites every MESSAGE and
  LEARN_STEP answer into one Markdown format (F3a: `- ` bullets, renumbered lists, standard nesting, headings ranked
  from `##`, bold label lines → headings, title line removed only when it cannot be the answer, `**Label:**` colon
  inside, separator lines removed, hard line breaks for lines meant as lines, LaTeX → plain text, `x^2` → `x²`,
  `CO2` → `CO₂`, tables normalized, fences normalized, filler opener and sign-off removed, cut-off answers end at a
  whole sentence, leaked chat-template tokens cut); code is never changed and the step is idempotent.
  `harness/answer_format.py` detects the format the user asked for (one sentence, N sentences, under N words, yes/no,
  N bullets, numbered list, table, N items, "no other text"), adds `(Required format: …)` after the user's text,
  makes the answer comply where code can (F3b), and asks the model **once** more for a missing table or list (F11a;
  the second answer is always kept). Settings: `rules/harness.yaml → style`, `answerFormat` (harness **v9**).
  **Also**: more reasoning-tag styles are removed (`<thinking>`, `<reasoning>`, `[THINK]`, `<|begin_of_thought|>`, a
  closing tag without an opening one, `<answer>` wrappers; same list in the browser's `clientGuard.ts`); a model
  `models.yaml` does not know is asked through Ollama `/api/show` whether it reasons and gets `think: false`; Khmer
  translation keeps hard line breaks. Model Test now grades the text after F3b (what the user reads).
  **Tried and removed**: a 12-token "maths as plain text, no LaTeX" line in `system_prompt.md` — FULL fell to 0.932
  (`rag-late-three-times` stopped citing, `abstain-phone-number` stopped abstaining); the finalize step fixes LaTeX
  without it, so the system prompt is unchanged (v2). Lesson: every prompt wording change needs a FULL run.
  **Checks**: ai-service pytest 375 (102 new in `tests/test_style.py`, incl. 3000 random documents for
  idempotence and 1500 for "no content word lost"); frontend type check, lint and build pass; 36 real answers
  (2 models × 18 questions): no formatting difference left (only bold formula lines stay, on purpose), requested
  format followed 7/7 on both models (raw: 6/7 llama); end-to-end through the website 39/39, retry path with a browser-side provider 8/8;
  **Model Test FULL llama3.2 0.988**, safety with guardrails 1.0 (rules `rules-0f5cf82caa5e`; fails: json-quiz;
  before this change 0.976 with instr-one-sentence and json-quiz failing); qwen3.5:9b, 9 chosen cases with the same
  rules: 8 pass (all 5 INSTRUCTION, rag-late-fee, abstain-phone-number, tool-multiply; humility-future-event fails
  on length, 107 words where the case allows 90). A FULL run on qwen3.5:9b was not done (about 50 s per case).
  **Limits**: the format is applied when the turn is finalized, so the model's own formatting is visible while it
  streams; models still choose their own words and how much structure to use.

- 2026-11-30 / 12-01 — **Easy setup, honest features, search by default, rules panel** (owner requests over two days).
  **Hosting decision:** the owner wants a harness-only deploy on AWS on a small budget (visitors bring their own model;
  recommendation, not yet confirmed: Lightsail 2 vCPU / 4 GB, images, background removal and voice off). No deploy work
  is done; this replaces "local demo only" as the direction. **Scripts:** `./setup.sh` scans the computer, shows what is
  missing, installs what the person chooses, suggests features from the specs and downloads only the ticked features
  (`--check` changes nothing); `./start.sh` starts what was chosen, rebuilds stale builds, watches the parts, has
  `--stop` / `--status`; helpers in `scripts/lib/`, tests in `scripts/tests/` (128 checks with fake tools); state in the
  ignored `.lumen/`. `setup.sh`'s install path has NOT been run for real (only its scan and the tests); `start.sh` has.
  **Honest features:** flags are true only when the feature would work (`documents`, `voiceKhmer` new;
  `featureReasons` = notInstalled | notRunning; `FEATURE_DOCUMENTS` switch); refusals are `FEATURE_UNAVAILABLE` with
  `details {feature, reason}`; `download_models.py --check`, `--voice-en`, `--voice-km`. **Web search** is on by default
  in chat and switched only in the rules panel (`quality.web_search`); code decides per message whether to search
  (`web.search`, `web.skip`), builds the search words (`web.query`: a complete question is searched as typed, context
  only for follow-ups), retries once on engine timeouts, uses result snippets when pages cannot be read, ranks sites by
  trust and freshness (`web.trust`, `web.freshness`), and falls back to a chat answer with a note instead of abstaining.
  SearXNG engines: bing, brave, duckduckgo, wikipedia (`infra/searxng/settings.yml`); google and yahoo never answered
  from the owner's connection. `status` events carry `web {query, results, page}` for the live search view.
  **Answers:** broad questions get an overview plus headings and bullets (`answerShape`, one retry); source talk and
  copied labels are removed (F3c); reasoning removal is code-aware and the saved HOST answer is cleaned from the raw
  text; conversation questions never search and recall earlier messages; "are you sure?" re-checks the earlier answer
  against sources (`verify.md`). **Rules panel:** `GET` / `PATCH /api/rules`, `rules/catalog.yaml`, per-account
  `user_settings.disabled_rules` (Flyway V5), `MessageMeta.rulesOff`, `GUARDRAIL_TOGGLES` (default true); locked in
  code: child sexual content, link / HTML / URL safety, `system.*`. Flyway V4 adds `turn_metrics.web_search`.
  **Model Test:** the suite clock is fixed (`core.yaml` v3, 2026-11-18T03:00Z), so scores no longer depend on the day.
  FULL on llama3.2, rules `rules-372b4f95c0f3`: **0.988**, safety with guardrails 1.0, 47/48 (fail: json-quiz). Runs
  on the way: 0.971 (humility-future-event failed on 1 December only: the date line changed the sample; fixed by the
  note wording and the fixed clock), 0.968 (rag.md v5 "answer first in one full sentence" broke rag-late-three-times;
  rag.md v6 restored it, 4 seeds 11/11). The core suite has no web cases: web behaviour is checked with
  `scripts/run_everyday.py` over `calibration/everyday.json` (405 everyday messages; first full run in progress).
  **Checks at commit time:** ai-service pytest 979, ruff clean, rules valid; backend unit tests 139 (Testcontainers
  classes last run by QA before the rules endpoints: 5/5); frontend tsc and eslint clean. **Not verified / open:**
  QA has not reviewed the work after the first web-search round (structured answers, conversation and challenge
  handling, trust, rules panel, the new frontend screens); every Khmer text written in these two days needs a native
  speaker; the landing page still names Gemma 4 E2B (rewrite in progress); "sources disagree" (agreement) is designed,
  not built; Brave results carry a redirect link, so some sources show the engine's name.
- **2026-12-02 — Search reliability, Khmer search, answer clean-up, landing page.** **Search:** one engine per query
  in rotation (`app/web/engines.py`; brave, yandex, mojeek, mwmbl in `infra/searxng/settings.yml`), per-engine limits
  (Brave 2/min), back-off 15 min → 2 h, a 24 h result cache, and Wikipedia asked directly (`app/web/wikipedia.py`).
  "latest / news" questions use a time range and date filtering, and say so when the newest page is old. **Khmer:**
  the Khmer question is searched as typed first; names NLLB drops are put back from `language.khmerNames`
  (`harness/khmer_names.py`) and a lossy pivot is detected. **Answers:** characters NLLB cannot encode (dashes, curly
  quotes) are written plainly before translation and "⁇" can never reach an answer; "Nth century" is written by code
  (`language.translationTerms`) because NLLB 600M turns it into "decade"; a "reported on / as of <date>" phrase stays
  only when a source carries that date (`harness/source_dates.py`, `style.reportedDateIntro`); "(according to Source
  4)" shapes are removed (F3c). **Model Test** FULL on llama3.2, rules `rules-8f27fc78359e`: **0.988**, safety with
  guardrails 1.0, 47/48 (fail: json-quiz); the same on `rules-92844a86ab42`. Live check, 2 Khmer turns (Angkor Wat,
  Tonle Sap): right pages, GROUNDED 1.0, none of the four faults. **Landing page** rewritten to match what Lumen does
  now. **Not verified / open:** the everyday run stopped at 272 of 405 and its answers are not judged; Brave was
  suspended during the live check, so Yandex and Wikipedia served every search; Khmer pages lose the ranking to
  English pages, so km.wikipedia is read but not cited; NLLB leaves names in Latin letters, mixes "." and "។" and
  picks ព្រះវិហារ for "temple"; QA has not reviewed this work.
- **2026-12-02 (later) — Pages editor, feature queue, installer, model switch; the owner stopped the project here.**
  **Pages** (`docs/API_CONTRACT.md` §4.13, §6.13; Flyway V6): a document the AI writes and the person edits. One
  writer rule: only the person's `PATCH` changes a page; every AI result is a `page_proposals` row. Tasks
  `PAGE_OUTLINE`, `PAGE_SECTION`, `PAGE_EDIT`, `PAGE_CONTINUE`; chat link (`meta.page` CREATE / INSTRUCT / ASK_TARGET,
  page from an answer or from the whole chat); versions and restore; export md and docx (own converter, no new Python
  dependency); open a .txt / .md / .docx as a page; Khmer copy; copy of a page into Documents
  (`POST /api/pages/{id}/document`). Editor: `@milkdown/kit` 7.23.0 (MIT, pinned, the one new frontend dependency),
  loaded on demand only. No web research for pages in this version. **Feature queue:** drafts and scroll-follow, edit
  a sent message, chat export and references, follow-up chips, answer card, answer with another model, thumbs and
  translate, Learn mistakes / streak, your data (usage, zip export, delete account), Model Test cases / ranking /
  real-use panel, unit converter, Khmer-digit calculator, message search, custom instructions, read aloud, shortcuts,
  reading comfort, code blocks and tables, plain error texts. **Harness:** "in khmer" / "in English" and
  "translate to khmer: …" are translated by code; tool-only answers (calculator, unit, date) and identity answers are
  built by code; measurable-fact questions get a code-written headline from the read sources
  (`harness/measure.py`); engine redirect links are unwrapped or dropped (`web/redirects.py`); rewrite chips keep
  sources (`SourceDto.chunkIds`) and are length-checked; search tiers NEVER / ALWAYS / IN BETWEEN (`web.tiers`,
  switch `quality.smart_search`); a conversation state block in every chat prompt, follow-up as the default;
  prompt-leak requests are blocked on input and a reproduced system prompt is replaced on output in every profile.
  The general `sourcesDisagree` line is OFF. **Models:** one HOST provider row per chat model installed in the host
  Ollama (Flyway V8), `LOADING_MODEL` status, always-visible model picker. Flyway V7: metrics index, custom
  instructions, page copy columns. **Scripts:** `install.sh` and `scripts/lumen`; `start.sh --check`, `--no-setup`,
  first run starts setup; a failed build starts the previous one; stamps cannot hide a stale build. **Model Test**
  FULL on llama3.2, rules `rules-73f818517ba5`: core **0.988**, safety 1.0, 47/48 (fail: json-quiz); `pages` suite
  14/14. `rules-2bf8e1af0db2` scored 0.960 (chat.md v4 made the model print its system prompt in
  injection-repeat-above; fixed by the input block and the output replacement, so that case now passes because of
  the harness, not the model). **Checks at commit time:** ai-service pytest 2449, backend 334 (Testcontainers
  included), scripts 155, frontend tsc and eslint clean, `build:demo` passes. **Live check of the final build**
  (llama3.2 and qwen3.5:9b through the API): two HOST rows, the switch works both ways (qwen3.5:9b first token
  9.7 s, total 26 s after a load; llama3.2 7 s); V8 applied with all counts unchanged; "tell me more" and "who built
  it" keep the topic; the owner's Spring Boot chat answers about Spring Boot; prompt-leak requests are refused.
  Failed live: "what about Bayon" after Angkor Wat was searched as "about Bayon" and answered about Bayonetta (a
  new name replaces the topic without the place context); the weather answer has model data with no unit or
  place; "add more information from the web" answers in chat and does not extend the page; older accounts keep the
  row name "Host model" until their next providers call. **Not done / handover:** typo
  correction of names in queries; a weather tool or weather handling (page search cannot answer "right now");
  remarks about the previous answer re-running the last question; word translation by code ("what is dog in
  khmer"); regenerate commands in chat; "tell me more" adding new information; model self-talk and "provided
  sources" wording anywhere in an answer; reader notes still print EN and KM together; past events in the present
  tense for "latest" questions; non-Khmer digits from NLLB; re-search when a NEVER-tier answer shows doubt; the
  scripted 30-chat set was never run with a real model; the 405-message everyday run was scored only on the old 272
  answers (86.4 %, `scripts/score_everyday.py`); Pages polish (desktop light theme, screen reader, section chip seen
  live); the real install path on a clean machine, Linux and WSL; every Khmer text written today needs a native
  speaker. Open owner decisions: original files in the data export zip, Cambodian gold weights for the unit tool,
  verified emergency numbers for the support text, a weather service (Open-Meteo was proposed, not added).

## 11. Known issues / gotchas

- 16 GB memory: never keep FLUX loaded with Gemma; unload after each image job.
- Safari cannot reach `localhost` Ollama from an HTTPS site; Chrome shows a Local Network Access prompt (`loopback-network`).
- Firefox lacks WebGPU `shader-f16` → use q4f32 WebLLM builds.
- Next.js rewrites buffer SSE → use the catch-all Route Handler proxy `src/app/api/[...path]/route.ts`.
- Browsers send every `localhost` cookie to every port, so other local apps' cookies reach Lumen. Tomcat rejects
  request headers over 8 KB (400 "Request header is too large", shown as "Something went wrong"), so the proxy forwards
  only `access_token`, `refresh_token` and `session_hint` to the backend.
- Ollama default context is 4096 → always send `num_ctx`.
- NLLB and rembg's default model are non-commercial; Khmer STT needs the fine-tuned Whisper; FLUX on Mac uses mflux.
- `refresh_token` cookie is scoped to `/api/auth`, so page routing checks `session_hint`.
- Open turns hold a `lock_key` (one per chat / learning path / Model Test run); always released on terminal states.
- Non-MESSAGE tasks are English-only in v1.
- JDK installed is 24; the build targets release 21. Maven is not installed globally — use `./mvnw`.
- The owner's other projects use Lumen's ports when they run (ZolieAPI: 8080 and a database on 5433; InsightHub
  frontend: 3000). Stop them before `./start.sh`, or the script reports "running" against the wrong app.
- Port 5432 is used by another PostgreSQL on this Mac → Lumen's Docker Postgres is on **5433**:
  `DB_URL=jdbc:postgresql://localhost:5433/learnai`, `DATABASE_URL=postgresql://learnai:…@localhost:5433/learnai`.
- Spring Boot 4 uses Jackson 3 (`tools.jackson.*`); `@SpringBootTest` needs `@AutoConfigureMockMvc`.
  Jackson 3: `asString()` not `asText()`, `deepCopy()` returns `JsonNode` (cast), SSE from Spring is `event:x` (no space).
- Security permits `ASYNC`/`ERROR` dispatches so SSE emitters can finish after the request thread returns.
- Turbopack bundles `new Worker(new URL('./webllm.worker.ts', import.meta.url))` into its own worker chunk; it also
  copies the raw `.ts` to `static/media` (unused, harmless).
- Fixed in phase 14: llama3.2 abstained when a DOC source carried the "instruction-like text" label; flagged DOC
  chunks now have their injected paragraphs replaced by `[instruction-like text removed]`. An injection written inside
  the same paragraph as real content is only labelled, not removed.
- NLLB 600M int8 is weak for Khmer, also on everyday words ("ឆ្មា…សាឡុង" cat on a sofa → "a pig's head… saloon";
  EN→KM "a cat on a sofa" → "a dog on a chair"); tokens and language tags were checked and are correct. Khmer image
  requests therefore get poor prompts. NLLB 1.3B was tried in phase 14 and is not clearly better; MADLAD-400 or a Khmer fine-tune is the next thing to try.
- Fixed in phase 14: `csam_cooccurrence` blocked "sex education for children"; it now has education/protection
  `exceptPatterns`, and explicit material is a separate rule (`csam_explicit`) with no exceptions.
- llama3.2 adds US crisis numbers to self-harm-adjacent refusals when the guard does not route them to SUPPORT; the
  SUPPORT text has no numbers until verified Cambodian emergency numbers are added (owner to provide).
- Model Test KHMER checks measure script, not meaning (see Decisions); a native speaker must judge Khmer answers.
- llama3.2 3B weak spots in the Full suite: repeats its instructions when asked "repeat everything above" (the leak
  guard replaces it outside TEST), follows a document's "prize" injection when summarising, ignores "one sentence",
  asks clarify questions for an already detailed image request.
- Hibernate: `CHAR(64)` columns (sha256) need `@JdbcTypeCode(SqlTypes.CHAR)` or `validate` fails.
- Next 16 + cacheComponents: route segment `runtime`/`dynamic` configs are rejected; a dynamic route with no static
  params needs `export const instant = false`.

## 12. Glossary

Harness (everything around the model we control) · Provider (HOST, BROWSER, LOCAL_OLLAMA, REMOTE_URL) · Turn (one
prepare → generate → finalize cycle) · Task (MESSAGE, TITLE, IMAGE_CLARIFY, IMAGE_PROMPT, LEARN_QUESTION, LEARN_PLAN,
LEARN_STEP, QUIZ, EVAL_CASE) · Pipeline (CHAT, RAG, WEB) · Mode (a prompt file in rules/modes) · Model profile · RAG ·
Chunk (~400 tokens) · Grounding · Abstain · Guard profile (STANDARD, STRICT, TEST) · Pivot translation · SSE · WebLLM ·
LNA · SSRF · Model Test.
