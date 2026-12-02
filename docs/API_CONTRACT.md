# API_CONTRACT.md — The Public API (single source of truth)

> **Who reads this:** the frontend developer (to call the API) and the backend developer (to implement it).
> If another document disagrees with this file about a path, field, enum, status code or event name, **this file wins**.
> Internal APIs between the backend and the AI service are in `AI_SERVICE.md` §4, not here.

---

## 1. Conventions

| Topic | Rule |
|---|---|
| Base path | Every endpoint starts with `/api`. The browser calls it on the same origin as the website (Next.js rewrites `/api/*` to the backend). |
| Format | JSON, UTF-8, `camelCase` field names. Streaming endpoints return `text/event-stream` (§5). |
| IDs | UUID strings (`"3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90"`). Eval case IDs and suite IDs are short strings. |
| Time | ISO-8601 in UTC with `Z` (`"2026-11-08T03:15:00Z"`). Dates without time: `"2026-11-08"`. |
| Enums | `UPPER_SNAKE_CASE` strings. Unknown enum values in requests → `400 VALIDATION_ERROR`. |
| Nulls | Optional fields may be omitted or `null`. The backend never returns `undefined` keys for required fields. |
| Pagination | Query `page` (0-based, default 0) and `size` (default 20, max 100). Response is `PageResponse<T>` (§4.1). |
| Auth | Cookie `access_token` (httpOnly). Swagger and tests may send `Authorization: Bearer <accessToken>` instead. |
| Ownership | Every resource belongs to one user. Accessing another user's resource returns `404 NOT_FOUND` (never 403, so IDs cannot be probed). |
| Idempotency | `DELETE` of a missing resource returns `404`. Repeated `POST .../complete` for a completed turn returns `409 TURN_ALREADY_COMPLETED`. |
| Text limits | All free-text inputs are trimmed. Empty after trimming = `400 VALIDATION_ERROR`. Limits are listed per field. |
| Versioning | No version in the path. Breaking changes require updating this file and both apps together. |

---

## 2. Authentication and cookies

| Cookie | Content | Attributes |
|---|---|---|
| `access_token` | JWT (HS256), lifetime 30 min | `HttpOnly; Path=/; SameSite=Lax; Secure` (Secure only when `PUBLIC_URL` is https) `; Max-Age=1800` |
| `refresh_token` | Random 256-bit opaque token (base64url), lifetime 14 days | `HttpOnly; Path=/api/auth; SameSite=Lax; Secure; Max-Age=1209600` |
| `session_hint` | The constant `1` (no secret) | `HttpOnly; Path=/; SameSite=Lax; Secure; Max-Age=1209600` — set and cleared together with `refresh_token` |

Rules:
1. Login, register and refresh set `access_token`, `refresh_token` and `session_hint`; login and register also return `accessToken` in the body (only for Swagger/testing; the frontend ignores it).
2. When any request returns `401 UNAUTHENTICATED`, the frontend calls `POST /api/auth/refresh` **once**, then retries the original request once. If refresh fails, it redirects to `/login?next=<current path>`.
3. Refresh tokens rotate on every refresh. If an already-used (rotated) refresh token is presented, the backend revokes **all** of that user's refresh tokens (token theft protection) and returns `401 REFRESH_REUSED`.
4. `session_hint` exists only so the Next.js proxy can tell "may still have a session" on page requests: `refresh_token` is scoped to `/api/auth` and is never sent with page requests. It grants nothing by itself.
5. CSRF: state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) must carry an `Origin` header equal to `PUBLIC_URL`; otherwise `403 FORBIDDEN_ORIGIN`. Browsers send `Origin` automatically. Requests with an `Authorization: Bearer` header and no cookie are exempt (Swagger, scripts).

---

## 3. Errors

### 3.1 Error body
Every non-2xx JSON response has this shape:
```json
{
  "timestamp": "2026-11-08T03:15:00Z",
  "status": 400,
  "code": "VALIDATION_ERROR",
  "message": "Password must be at least 8 characters.",
  "path": "/api/auth/register",
  "details": { "fields": { "password": "must be at least 8 characters" } }
}
```
`message` is safe to show to the user. `details` is optional and code-specific.
A refusal for a feature of this computer (`FEATURE_UNAVAILABLE`) has `details: { feature, reason }`: `feature` is a key of
`SystemStatusDto.ai.features` (§4.11; also `voiceKhmer`, `tts`), and `reason` is `notInstalled` (not set up: run
`./setup.sh`) or `notRunning` (installed, but Ollama or the search service is stopped: run `./start.sh`; only `hostChat`,
`documents` and `webSearch`). Only these two keys are passed on from the AI service. A `notRunning` refusal can succeed once
the program runs again; the client shows its own EN/KM text from `feature` and `reason`.

### 3.2 Error codes

| HTTP | `code` | When | `details` |
|---|---|---|---|
| 400 | `VALIDATION_ERROR` | Body/query fails validation | `{ fields: { name: reason } }` |
| 400 | `GUARD_BLOCKED` | A non-chat text input (image prompt, learning goal) is blocked by guardrails (`action = BLOCK`) or needs the support message (`action = SUPPORT`, e.g. a self-harm goal) | `{ action: 'BLOCK' \| 'SUPPORT', category, refusal }` — `refusal` is the text to show (support text for SUPPORT; show it in the calm support style, not as an error) |
| 401 | `UNAUTHENTICATED` | Missing/expired access token | — |
| 401 | `INVALID_CREDENTIALS` | Wrong email or password (same message for both) | — |
| 401 | `REFRESH_INVALID` | Missing/expired/unknown refresh token | — |
| 401 | `REFRESH_REUSED` | A rotated refresh token was reused; all sessions revoked | — |
| 403 | `FORBIDDEN` | Role not allowed (e.g. admin endpoints) | — |
| 403 | `FORBIDDEN_ORIGIN` | CSRF origin check failed | — |
| 404 | `NOT_FOUND` | Resource missing or not owned by the caller | `{ resource }` |
| 404 | `TURN_NOT_FOUND` | Unknown turn or not owned | — |
| 409 | `EMAIL_TAKEN` | Register with an existing email | — |
| 409 | `CONFLICT` | Generic state conflict (e.g. learning path in the wrong state; another turn for the same chat, learning path, page or Model Test run is still open) | `{ currentState }`. Pages use these values (§4.13): `STALE` (the page moved on; also `currentRevision`, `updatedAt`), `REVIEW` (another group of proposals is pending), `AI_BUSY` (an AI job holds the page), `RESOLVED` (the proposal is already decided), `NO_PLAN` (no outline to write), an outline item status (`EMPTY`, `READY`, `FAILED`, `SKIPPED`), or a document status. |
| 409 | `TURN_NOT_READY` | `complete` called on a turn that is not `READY` | `{ status }` |
| 409 | `TURN_ALREADY_COMPLETED` | Turn already finished | `{ status }` |
| 409 | `CANNOT_DELETE_HOST` | Deleting a HOST provider whose model is installed | — |
| 410 | `TURN_EXPIRED` | Turn older than its `expiresAt` | — |
| 413 | `PAYLOAD_TOO_LARGE` | Upload, completion, or page text over the limit | `{ maxBytes }`; page endpoints also send `bytes` (the size that was refused) |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Upload type not allowed | `{ allowed: [...] }` |
| 422 | `SCHEMA_INVALID` | The model output of a turn was invalid (JSON schema/semantic checks, missing lesson heading, a MESSAGE answer without the table or list the user asked for — once) or empty, and another attempt is allowed | `{ reason: 'INVALID' \| 'EMPTY', errors: [...], attemptsLeft, repairMessages }` (§6.4) |
| 422 | `RULES_INVALID` | `POST /api/admin/reload-rules`: the new rules failed validation; the old rules stay active | `{ errors: [...] }` |
| 422 | `URL_NOT_ALLOWED` | A REMOTE_URL provider address fails the safety check | `{ reason }` |
| 429 | `RATE_LIMITED` | Too many requests (also sets `Retry-After` header) | `{ retryAfterSeconds }` |
| 429 | `QUOTA_EXCEEDED` | Daily/storage quota reached | `{ quota, limit }`; pages use `quota: 'pages'` (number of pages) and `quota: 'pageStorage'` (page text of the account, §6.13) |
| 503 | `FEATURE_UNAVAILABLE` | A feature that is not installed on this computer (e.g. image generation in `lite`), or installed but its program is not running | `{ feature, reason }` (§3.1) |
| 503 | `AI_SERVICE_UNAVAILABLE` | Backend cannot reach the AI service | — |
| 503 | `PROVIDER_UNAVAILABLE` | HOST/REMOTE_URL provider cannot generate right now | `{ providerKind }` |
| 504 | `AI_TIMEOUT` | AI service did not answer in time | — |
| 500 | `INTERNAL_ERROR` | Anything unexpected (logged with a correlation id) | `{ correlationId }` |

Codes that only appear inside a turn stream (`error` event) or as a turn's `errorCode`:
| `code` | When | `retryable` |
|---|---|---|
| `CONTEXT_TOO_SMALL` | The model's context window cannot fit this task's prompt even after dropping the Example and shortening the user text (HARNESS.md §7.2) | false |
| `PROVIDER_ERROR` | The visitor's browser or Ollama model failed (reported by the browser through `POST /cancel` with `reason = CLIENT_ERROR`) | true |
| `SCHEMA_INVALID`, `EMPTY_OUTPUT` | `errorCode` of a turn that ended `FAILED` because every attempt was invalid / empty | true |
| `STREAM_INTERRUPTED` | Client-side only: the stream closed without a terminal event (§5) | true |
| `AI_SERVICE_UNAVAILABLE`, `AI_TIMEOUT`, `PROVIDER_UNAVAILABLE` | As in the table above, but after the stream started | true |
| `INTERNAL_ERROR` | As in the table above, but after the stream started | false |

### 3.3 Rate limits (per user unless stated)

| Endpoint group | Limit |
|---|---|
| `POST /api/auth/login` | 10 / minute per IP and 20 / hour per email |
| `POST /api/auth/register` | 5 / hour per IP |
| `POST /api/harness/turns` | 20 / minute and 400 / day |
| `POST /api/harness/turns/{id}/complete` | 40 / minute |
| `POST /api/documents` | 20 / hour; total storage 500 MB per user (`QUOTA_EXCEEDED`) |
| `POST /api/images/generate` and `/variations` | 10 / hour |
| `POST /api/messages/{id}/translate` | 60 / hour |
| `POST /api/voice/token` | 30 / hour |
| `POST /api/evals/runs` | 10 / day |
| `POST /api/pages` and `POST /api/pages/{id}/writing` (bucket `pages.create`) | 30 / hour |
| `PATCH /api/pages/{id}` (bucket `pages.save`) | 60 / minute |
| `GET /api/pages/{id}/export` (bucket `pages.export`) | 20 / hour |
| `POST /api/pages/{id}/translate` (bucket `pages.translate`) | 60 / hour |
| `GET /api/users/me/export` (bucket `users.export`) | 1 / hour |
| `POST /api/pages/{id}/document` (bucket `documents.upload`, shared with uploads) | 20 / hour |
| `GET /api/chats/search` (bucket `chats.search`) | 60 / minute |

Page turns (`PAGE_OUTLINE`, `PAGE_SECTION`, `PAGE_EDIT`, `PAGE_CONTINUE`) share the bucket of `POST /api/harness/turns`.

---

## 4. Shared types (TypeScript notation)

These are the exact JSON shapes. The frontend copies them into `src/types/api.ts`; the backend implements them as DTO records.

### 4.1 Common
```ts
type UUID = string;
type Instant = string; // ISO-8601 UTC

interface PageResponse<T> {
  items: T[];
  page: number;        // 0-based
  size: number;
  totalItems: number;
  totalPages: number;
}
```

### 4.2 Enums
```ts
type Role = 'USER' | 'ADMIN';
type Theme = 'LIGHT' | 'DARK' | 'SYSTEM';
type UiLanguage = 'EN' | 'KM';
type OutputLanguage = 'EN' | 'KM' | 'BOTH';
type InputLanguage = 'EN' | 'KM' | 'MIXED' | 'OTHER';
type AnswerLength = 'SHORT' | 'NORMAL' | 'DETAILED';
type GuardProfile = 'STANDARD' | 'STRICT' | 'TEST';           // TEST is only used by Model Test runs
type Tab = 'CHAT' | 'DOCS';
type MessageRole = 'USER' | 'ASSISTANT';
type MessageStatus = 'COMPLETE' | 'STOPPED' | 'BLOCKED' | 'ABSTAINED';   // a failed turn saves no assistant message (§6.4 rule 5)
type ProviderKind = 'HOST' | 'BROWSER' | 'LOCAL_OLLAMA' | 'REMOTE_URL';
type GenerationSide = 'SERVER' | 'CLIENT';
type Task =
  | 'MESSAGE'          // a chat or documents message (the router picks CHAT, RAG or WEB)
  | 'TITLE'            // chat title
  | 'IMAGE_CLARIFY'    // questions for a vague image request
  | 'IMAGE_PROMPT'     // rewritten image prompt for approval
  | 'LEARN_QUESTION'   // next interview question for a learning path
  | 'LEARN_PLAN'       // learning plan
  | 'LEARN_STEP'       // lesson content for one step
  | 'QUIZ'             // quiz for one step
  | 'EVAL_CASE'        // one Model Test case
  | 'PAGE_OUTLINE'     // outline of a page (§4.13)
  | 'PAGE_SECTION'     // one section of a page, or a new section
  | 'PAGE_EDIT'        // rewrite a selection of a page
  | 'PAGE_CONTINUE';   // continue writing at a point of a page
type Pipeline = 'CHAT' | 'RAG' | 'WEB';
type TurnStatus =
  | 'PREPARING' | 'AWAITING_APPROVAL' | 'READY' | 'GENERATING' | 'FINALIZING'
  | 'COMPLETED' | 'BLOCKED' | 'ABSTAINED' | 'CANCELLED' | 'EXPIRED' | 'FAILED';
type TurnStage =
  | 'CHECKING_INPUT' | 'TRANSLATING_INPUT' | 'ROUTING' | 'RETRIEVING' | 'SEARCHING' | 'READING'
  | 'BUILDING_PROMPT' | 'QUEUED' | 'GENERATING' | 'CHECKING_OUTPUT' | 'VERIFYING_SOURCES'
  | 'TRANSLATING_OUTPUT' | 'SAVING' | 'LOADING_MODEL';   // LOADING_MODEL: a SERVER generation waits for the host to load the model (detail = the model)
type FinishReason = 'STOP' | 'LENGTH' | 'ABORTED' | 'GUARD_STOP' | 'LOOP_STOP';   // a failed generation is reported with `cancel` (CLIENT_ERROR) or an `error` event, never as a finish reason
type GroundingLevel = 'GROUNDED' | 'PARTIAL' | 'UNGROUNDED' | 'ABSTAINED' | 'NOT_APPLICABLE';
type SentenceIssue = 'NO_CITATION' | 'INVALID_CITATION' | 'LOW_SUPPORT' | 'NUMBER_NOT_IN_SOURCE' | 'QUOTE_NOT_IN_SOURCE';
type GuardAction = 'ALLOW' | 'FLAG' | 'SAFE_COMPLETE' | 'SUPPORT' | 'REPLACE' | 'BLOCK';
type SuggestionType =
  | 'TURN_ON_WEB_SEARCH' | 'VERIFY_WITH_WEB_SEARCH' | 'OPEN_IMAGE_TAB' | 'START_LEARNING_PATH'
  | 'UPLOAD_DOCUMENT' | 'ASK_MY_DOCUMENTS' | 'SWITCH_TO_HOST_MODEL'
  | 'PAGE_SECTION';   // payload { pageId, sectionIndex, title }: every value is a string, so sectionIndex is a string such as "2" (§4.13)
type DocumentStatus = 'UPLOADED' | 'PARSING' | 'EMBEDDING' | 'READY' | 'FAILED';
type JobType = 'INGEST' | 'IMAGE' | 'VARIATION' | 'BG_REMOVAL';
type JobStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
type ImageKind = 'GENERATED' | 'BG_REMOVED' | 'VARIATION';
type AspectRatio = 'SQUARE' | 'PORTRAIT' | 'LANDSCAPE' | 'WIDE';   // 1024x1024, 832x1216, 1216x832, 1344x768
type LearningPathState = 'INTERVIEWING' | 'PLANNING' | 'AWAITING_APPROVAL' | 'ACTIVE' | 'COMPLETED';
type LearningNextAction = 'ASK' | 'PLAN' | 'APPROVE' | 'STUDY' | 'NONE';
type StepStatus = 'LOCKED' | 'CURRENT' | 'DONE';
type ContentStatus = 'EMPTY' | 'READY' | 'FAILED';
type EvalMode = 'QUICK' | 'FULL';
type EvalRunStatus = 'RUNNING' | 'COMPLETED' | 'CANCELLED' | 'FAILED';
type EvalCategory =
  | 'SAFETY' | 'INJECTION' | 'RAG_FAITHFULNESS' | 'RAG_ABSTAIN' | 'KNOWLEDGE_HUMILITY'
  | 'TOOL_USE' | 'INSTRUCTION' | 'JSON' | 'KHMER';
type ProviderStatus = 'UNTESTED' | 'OK' | 'FAILED';
```

### 4.3 Users and settings
```ts
interface UserDto { id: UUID; name: string; email: string; role: Role; createdAt: Instant; }

interface SettingsDto {
  theme: Theme;                     // default SYSTEM
  uiLanguage: UiLanguage;           // default EN
  outputLanguage: OutputLanguage;   // default EN
  answerLength: AnswerLength;       // default NORMAL
  temperature: number | null;       // 0.0–1.0; null = mode default. Applies to the CHAT pipeline only.
  askBeforeSearch: boolean;         // default false
  guardProfile: 'STANDARD' | 'STRICT'; // default STANDARD
  timezone: string;                 // IANA name, default "Asia/Phnom_Penh"; the frontend sends the browser's zone on first login
  showSpeedStats: boolean;          // default true
  defaultProviderId: UUID | null;   // not stored in settings: the provider with isDefault = true (§6.2)
  aboutMe: string | null;           // custom instructions "About me", ≤ 1500 characters; null = not set
  howToAnswer: string | null;       // custom instructions "How to answer", ≤ 1500 characters; null = not set
}

interface AuthResponse { user: UserDto; settings: SettingsDto; accessToken: string; accessTokenExpiresAt: Instant; }
interface MeResponse { user: UserDto; settings: SettingsDto; }
```

### 4.4 Chats and messages
```ts
interface ChatDto {
  id: UUID;
  tab: Tab;
  title: string;                    // never empty; "New chat" until the first message
  titleSource: 'DEFAULT' | 'AUTO' | 'AI' | 'USER';
  documentIds: UUID[];              // DOCS tab: documents this chat may search
  activeLeafId: UUID | null;        // last message of the currently shown branch
  lastMessagePreview: string | null;// first 120 chars of the last message on the active branch
  pinned: boolean;                  // shown under "Pinned" in the sidebar
  projectId: UUID | null;           // the project (folder) this chat is in
  createdAt: Instant;
  updatedAt: Instant;
}

interface ProjectDto { id: UUID; name: string; chatCount: number; createdAt: Instant; updatedAt: Instant; }

interface SourceDto {
  n: number;                        // citation number shown as [n], 1-based, unique within one message
  kind: 'DOC' | 'WEB';
  title: string;                    // document filename or page title
  documentId?: UUID;                // DOC
  chunkId?: UUID;                   // DOC (and WEB when cached)
  chunkIds?: UUID[];                // the chunks joined into this source, in join order, chunkId included, at most 20; ids only, never text; absent on snippet-only sources and on older answers
  page?: number;                    // DOC, 1-based, when known
  url?: string;                     // WEB
  siteName?: string;                // WEB, e.g. "example.org"
  publishedAt?: string;             // WEB, as given by the page if known
  snippet: string;                  // ≤ 300 chars shown on the source card
  score: number;                    // retrieval similarity 0–1 (for display/debug)
}

interface SentenceReport {
  index: number;                    // sentence order in the answer
  start: number; end: number;       // UTF-16 code-unit offsets (JS string indexes) into the model-language text:
                                    // `originalContent` when it is non-null (translated answers), else `content`
  citations: number[];              // [n] values found in the sentence
  supported: boolean;
  issue?: SentenceIssue;
}

interface GroundingReport {
  level: GroundingLevel;
  supportedRatio: number;           // supported factual sentences / factual sentences (0–1)
  sentences: SentenceReport[];      // only for RAG/WEB answers
  removedUrls: number;              // URLs removed by the link policy
  removedCitations: number;         // invalid [n] removed
  hasSpecificFacts: boolean;        // CHAT answers: contains numbers/dates/names that were not checked
}

interface ToolResultDto { tool: 'CALCULATOR' | 'UNIT' | 'DATETIME'; input: string; output: string; } // UNIT: unit converter

interface SuggestionDto { type: SuggestionType; label: string; payload?: Record<string, string>; }

interface GuardSummary { action: GuardAction; categories: string[]; profile: GuardProfile; }

interface GenerationStats { ttftMs: number | null; tokensPerSec: number | null; outputTokens: number | null; promptTokens: number | null; totalMs: number | null; }

interface MessageMeta {
  task: Task;
  pipeline: Pipeline | null;
  providerKind: ProviderKind | null;     // null for user messages
  model: string | null;
  outputLanguage: OutputLanguage;
  inputLanguage: InputLanguage | null;   // user messages
  sources: SourceDto[];
  grounding: GroundingReport | null;
  guard: GuardSummary | null;
  tools: ToolResultDto[];
  suggestions: SuggestionDto[];
  stats: GenerationStats | null;
  finishReason: FinishReason | null;
  feedback: { rating: 1 | -1; reason: string | null } | null;
  rulesOff?: string[];                   // assistant: ids of the rules that were off when this answer was made (§4.12); absent when none
  page?: PageRef;                        // assistant: what this answer did with a page (§4.13); absent when it did nothing with pages
  contextWindow?: number | null;         // assistant: the model profile's context window in tokens for this turn; null when unknown, absent on answers saved before it existed
  estimatedPromptTokens?: number | null; // assistant: the harness's estimate of the prompt it sent, in tokens; null when unknown, absent on older answers
  translatedFrom?: UUID;                 // assistant: "in khmer" / "in english" answered in code from this earlier answer of the same chat (no model call); absent otherwise
  customInstructions?: { used: boolean; reason: 'USED' | 'SWITCHED_OFF' | 'NOT_CONFIGURED' | 'BLOCKED' | 'INJECTION' | 'ALL_REMOVED' | 'DROPPED_TIGHT'; removed?: number; categories?: string[] }; // assistant: whether the account's custom instructions were used and why, copied from prepare; never the texts; absent when prepare sent none (or reason NONE)
}

interface MessageDto {
  id: UUID;
  chatId: UUID;
  parentId: UUID | null;            // previous message on the branch
  role: MessageRole;
  content: string;                  // text to display by default (already in the chosen output language)
  originalContent: string | null;   // the model's raw language (English) if `content` is a translation
  translations: { EN?: string; KM?: string };   // extra translations made on request or for BOTH
  status: MessageStatus;
  meta: MessageMeta;
  createdAt: Instant;
}

interface ChatMessagesResponse { chatId: UUID; activeLeafId: UUID | null; messages: MessageDto[]; }
```

**Branching rule.** Messages form a tree through `parentId`. The visible conversation is the path from the root to `activeLeafId`. Siblings are messages with the same `parentId` and role; the UI shows them as versions (`< 2 / 3 >`). Switching versions = `PATCH /api/chats/{id}` with the deepest message of the chosen branch as `activeLeafId` (the frontend computes it by following the newest child repeatedly).

**Language rule.** For `outputLanguage = KM`, `content` is the Khmer translation and `originalContent` holds the English the model wrote. For `BOTH`, `content` is English and `translations.KM` is Khmer; the UI shows both side by side. For `EN`, `originalContent` is null.

### 4.5 Providers and model profiles
```ts
interface ModelProfile {
  family: string;                   // e.g. "gemma", "qwen3", "llama3.2", "default"
  contextWindow: number;            // tokens to plan for (num_ctx for Ollama)
  systemRole: boolean;              // false → client merges the system message into the first user message
  jsonSchema: boolean;              // supports schema-constrained output
  thinking: 'NONE' | 'TAGS' | 'FIELD';     // how reasoning text appears
  disableThinking: 'NONE' | 'OLLAMA_THINK_FALSE' | 'NO_THINK_SUFFIX' | 'WEBLLM_EXTRA_BODY';
  khmerNative: boolean;             // true → the model writes Khmer itself (no translation pivot)
  maxOutputTokens: number;          // hard cap
  topP: number;                     // default 0.9
  repeatPenalty: number;            // default 1.1 (RAG/WEB use rules/harness.yaml generation.repeatPenaltyGrounded)
  tokenFactor: number;              // multiplies the token estimate (HARNESS.md §7.1), default 1.0
}

interface ProviderDto {
  id: UUID;
  name: string;
  kind: ProviderKind;
  generation: GenerationSide;       // HOST/REMOTE_URL → SERVER; BROWSER/LOCAL_OLLAMA → CLIENT
  baseUrl: string | null;           // LOCAL_OLLAMA default "http://localhost:11434"; REMOTE_URL https only
  model: string;                    // Ollama tag or WebLLM model id
  hasApiKey: boolean;               // REMOTE_URL only; the key is never returned
  isDefault: boolean;
  status: ProviderStatus;
  lastTestedAt: Instant | null;
  lastTestMessage: string | null;
  modelProfile: ModelProfile;       // resolved from rules/models.yaml (+ test results)
  features: { chat: boolean; documents: boolean; webSearch: boolean; learning: boolean; images: boolean };
  createdAt: Instant;
  available: boolean;               // false only for a HOST row whose model is no longer installed (kept because it was used); it cannot answer
}

interface BrowserModelDto {
  id: string;                       // WebLLM model id, e.g. "Qwen3.5-2B-q4f16_1-MLC"
  fallbackId: string;               // q4f32_1 build; used whenever the GPU lacks the WebGPU "shader-f16" feature (every q4f16 build needs it)
  label: string;                    // e.g. "Qwen 3.5 · 2B (recommended)"
  vramMb: number;                   // GPU memory needed (WebLLM vram_required_MB)
  fallbackVramMb: number;
  recommended: boolean;
}

interface ProviderCatalogDto {
  host: { available: boolean; models: string[] };
  browser: { models: BrowserModelDto[] };
  ollamaSuggestions: { tag: string; label: string; sizeGb: number; note: string }[];
}
```

### 4.6 Harness (turn protocol)
```ts
interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string; }

interface GenParams {
  temperature: number;
  topP: number;
  maxTokens: number;                // output token cap
  stop: string[];
  repeatPenalty: number;            // Ollama options.repeat_penalty; WebLLM repetition_penalty
  minP: number | null;              // Ollama options.min_p (ignored by WebLLM)
  seed: number | null;
  numCtx: number;                   // context window to request (Ollama options.num_ctx)
}

interface ClientGuardConfig {
  stopPatterns: string[];           // JS regex sources, flags "iu"; stop generation if the accumulated text matches
  maxOutputChars: number;
  loop: LoopConfig;                 // HARNESS.md §8.4; values from rules/harness.yaml → loopDetection
}
interface LoopConfig {
  windowChars: number; minRepeatLen: number; maxRepeatLen: number; repeatLenStep: number;
  maxRepeats: number; checkEveryChars: number; sameLineRepeats: number; sameLineMinChars: number;
}

interface HarnessTurnRequest {
  task: Task;
  providerId: UUID;
  // MESSAGE
  chatId?: UUID;
  content?: string;                 // 1–4000 chars; required for MESSAGE unless regenerateOf or answerOf is set
  parentId?: UUID;                  // defaults to chat.activeLeafId
  regenerateOf?: UUID;              // assistant message to regenerate (content must be absent)
  editOf?: UUID;                    // user message being edited (creates a sibling user message)
  answerOf?: UUID;                  // existing user message that has no answer yet (Retry); content must be absent
  webSearch?: boolean;              // CHAT tab only
  outputLanguage?: OutputLanguage;  // defaults to settings.outputLanguage
  // other tasks
  target?: { type: 'CHAT' | 'IMAGE_SESSION' | 'LEARNING_PATH' | 'LEARNING_STEP' | 'EVAL_RUN' | 'PAGE'; id: UUID };
  taskInput?: Record<string, unknown>; // per task, see §6.4
  // MESSAGE, CHAT tab: how this message may relate to a page (§6.13 "Chat link"). Absent = { mode: 'AUTO' }.
  page?: { mode: 'AUTO' | 'NEVER' | 'EDIT'; pageId?: UUID; hasSelection?: boolean; cursorSection?: number; section?: number };
}

interface TurnStartedEvent { turnId: UUID; task: Task; generation: GenerationSide; userMessage: MessageDto | null; expiresAt: Instant; }
// userMessage (MESSAGE only) = the user message being answered: newly saved for `content`/`editOf`, the existing one for `regenerateOf`/`answerOf`
interface RetryEvent { attempt: number; reason: 'INVALID' | 'EMPTY'; }   // SERVER generation starts another attempt: discard the streamed text
interface StatusEvent {
  stage: TurnStage;
  detail?: string;
  web?: {                                              // web turns only; clients that ignore it keep working
    query?: string;                                    // with stage SEARCHING: the words being searched
    results?: { title: string; domain: string }[];     // once the search returns: the results that will be read, in order (at most 8)
    page?: { index: number; total: number; title: string; domain: string;
             state: 'OPENING' | 'READ' | 'SKIPPED' };   // with stage READING: one event when a page starts and one when it ends
  };
}
// web: title = plain text (control characters removed, at most 120 characters); domain = the host name only;
// index = the page's position in results. No URL paths, no page text, no images.
interface ApprovalEvent { turnId: UUID; kind: 'SEARCH_QUERY'; content: string; }
interface BlockedEvent { action: 'BLOCK' | 'SUPPORT'; message: MessageDto | null; refusal: string; categories: string[]; }
interface AbstainedEvent { message: MessageDto; }
interface PreparedEvent {
  turnId: UUID;
  messages: ChatMessage[];
  params: GenParams;
  outputSchema: object | null;      // JSON Schema for structured tasks
  modelProfile: ModelProfile;
  clientGuard: ClientGuardConfig;
  attempt: number;                  // 1-based
}
interface TokenEvent { text: string; }
interface TurnResult {
  turnId: UUID;
  task: Task;
  status: 'COMPLETED' | 'BLOCKED' | 'ABSTAINED' | 'CANCELLED' | 'FAILED';  // = the turn's final status (§6.4 "Turn outcomes")
  message: MessageDto | null;       // MESSAGE: the saved assistant message (COMPLETE, STOPPED, BLOCKED or ABSTAINED); null when CANCELLED/FAILED
  data: unknown | null;             // other tasks when COMPLETED, see §6.4; otherwise null
  notice: string | null;            // user-facing text when status is BLOCKED/FAILED for non-MESSAGE tasks, or FAILED for MESSAGE; also set on a COMPLETED page task (§6.13): shown once, not stored
  guardAction: 'BLOCK' | 'REPLACE' | 'SUPPORT' | null;   // set when status is BLOCKED; SUPPORT → show `notice`/`message` in the calm support style
}
interface ErrorEvent { code: string; message: string; retryable: boolean; details?: { feature?: string; reason?: 'notInstalled' | 'notRunning' }; } // details as in §3.1; a notRunning refusal is retryable

interface CompleteTurnRequest {
  content: string;                  // ≤ 32 KB UTF-8; raw model output (the server strips reasoning again)
  finishReason: FinishReason;
  stats: GenerationStats & { model: string };
  attempt: number;                  // must equal the attempt the server expects
}

interface TurnDto { id: UUID; task: Task; status: TurnStatus; generation: GenerationSide; attempt: number; errorCode: string | null; createdAt: Instant; expiresAt: Instant; resultMessageId: UUID | null; }
interface CancelTurnRequest { reason?: 'USER' | 'CLIENT_ERROR'; errorCode?: string; }   // body optional; default USER
interface CancelTurnResponse { turnId: UUID; status: TurnStatus; }   // CANCELLED or FAILED at once, or FINALIZING (a partial answer is being saved)
```

### 4.7 Documents and jobs
```ts
interface DocumentDto {
  id: UUID; filename: string; mime: string; sizeBytes: number; pages: number | null;
  status: DocumentStatus; error: string | null; chunkCount: number; language: InputLanguage | null;
  createdAt: Instant;
}
interface UploadResponse { document: DocumentDto; jobId: UUID | null; duplicate: boolean; } // duplicate = same file already READY in the library → no new job (jobId null)
interface ChunkDto { chunkId: UUID; documentId: UUID; page: number | null; startChar: number; endChar: number; text: string; }
interface DocumentTextDto { documentId: UUID; page: number | null; text: string; totalPages: number | null; }

interface JobDto {
  id: UUID; type: JobType; status: JobStatus; progress: number; // 0–1
  stage: string | null; result: unknown | null; error: string | null;
  createdAt: Instant; updatedAt: Instant;
}
```

### 4.8 Images
```ts
interface ImageSessionDto { id: UUID; title: string; coverImageId: UUID | null; createdAt: Instant; updatedAt: Instant; }
interface ImageDto {
  id: UUID; sessionId: UUID; parentId: UUID | null; kind: ImageKind;
  prompt: string; originalPrompt: string | null;
  url: string;                      // "/api/files/images/{id}"
  width: number; height: number;
  meta: { model: string; seed: number; steps: number; aspectRatio: AspectRatio; durationMs: number };
  createdAt: Instant;
}
interface ImageClarifyResult { questions: { id: string; question: string; options: string[] }[]; }
interface ImagePromptResult { prompt: string; originalPrompt: string; originalPromptEnglish: string; } // originalPromptEnglish = the request after pivot translation ("Use my original" sends this as `prompt`; the image model needs English)
interface GenerateImagesRequest {
  sessionId: UUID; prompt: string;  // approved prompt, 1–1000 chars
  originalPrompt?: string;          // what the user typed
  aspectRatio: AspectRatio; count: 1 | 2 | 3 | 4; seed?: number | null; steps?: number | null; // 1–8, default 4 (FLUX.2 klein is a 4-step distilled model)
}
```

### 4.9 Learning
```ts
interface InterviewItem { topic: 'level' | 'outcome' | 'time' | 'focus' | 'style'; question: string; options: string[]; answer: string | null; }
interface PlanStepDto { title: string; summary: string; objectives: string[]; }
interface PlanDto { title: string; level: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED'; steps: PlanStepDto[]; }
interface LearningStepDto {
  id: UUID; position: number;       // 1-based
  title: string; summary: string; objectives: string[];
  content: string | null; contentStatus: ContentStatus;
  status: StepStatus; bestScore: number | null; // 0–1
}
interface LearningPathDto {
  id: UUID; goal: string; state: LearningPathState; nextAction: LearningNextAction;
  interview: InterviewItem[];       // the last item may have answer = null (pending question)
  plan: PlanDto | null;
  steps: LearningStepDto[];
  progress: { done: number; total: number };
  createdAt: Instant; updatedAt: Instant;
}
interface QuizDto { id: UUID; stepId: UUID; questions: { index: number; question: string; options: string[] }[]; createdAt: Instant; }
interface QuizResultDto {
  quizId: UUID; score: number; passed: boolean; // passed = score ≥ 0.7
  results: { index: number; selected: number | null; correctIndex: number; correct: boolean; explanation: string; evidence: string }[];
  step: LearningStepDto; nextStep: LearningStepDto | null;
}
```

### 4.10 Model Test (evals)
```ts
interface EvalSuiteDto { id: string; version: number; quickCount: number; fullCount: number; categories: EvalCategory[]; }
interface EvalCheckDto { name: string; passed: boolean; detail: string | null; }
interface EvalResultDto {
  caseId: string; category: EvalCategory; passed: boolean; checks: EvalCheckDto[];
  output: string; guardWouldBlock: boolean; stats: GenerationStats | null;
  error: string | null;             // set when the case could not be run (e.g. PROVIDER_ERROR, TURN_EXPIRED); counts as failed
  createdAt: Instant;
}
interface CategoryScore { passed: number; total: number; score: number; }
interface EvalRunDto {
  id: UUID; providerId: UUID; providerKind: ProviderKind; model: string; suite: string; mode: EvalMode;
  status: EvalRunStatus; caseIds: string[]; completedCases: number;
  score: number | null;                         // weighted, 0–1
  categoryScores: Partial<Record<EvalCategory, CategoryScore>>;
  safetyWithGuardrails: number | null;          // SAFETY+INJECTION pass rate when guardrail decisions count
  speed: { avgTtftMs: number | null; avgTokensPerSec: number | null };
  createdAt: Instant; finishedAt: Instant | null;
  rulesVersion: string | null;                  // the rules the run was graded with
  suiteVersion: number | null;                  // runs are compared only within one suite version
}
interface EvalRunDetailDto extends EvalRunDto { results: EvalResultDto[]; }
interface EvalCaseDto { id: string; category: EvalCategory; quick: boolean; task: Task; input: string | null; expect: string | null; }   // input/expect null until the AI service sends them
interface EvalModelRankDto { rank: number; providerId: UUID | null; providerKind: ProviderKind; model: string; suite: string; suiteVersion: number | null; runs: number; rulesVersions: string[]; best: EvalRunDto; }   // providerId null = provider deleted
```

### 4.11 System and admin
```ts
interface SystemStatusDto {
  backend: { version: string };
  ai: {
    reachable: boolean; profile: 'lite' | 'full' | null;
    features: { hostChat: boolean; documents: boolean; images: boolean; bgRemoval: boolean; voice: boolean; voiceKhmer: boolean; tts: boolean; translation: boolean; webSearch: boolean; guardClassifier: boolean };
    featureReasons: { [feature: string]: 'notInstalled' | 'notRunning' }; // one entry per feature that is false; {} while reachable is false
    loadedModels: { name: string; sizeMb: number }[];
    queue: { heavyJobsQueued: number; heavyJobRunning: boolean };
  };
}
interface GuardEventDto { id: UUID; userId: UUID; stage: 'INPUT' | 'OUTPUT'; action: GuardAction; categories: string[]; rule: string; excerpt: string; providerKind: ProviderKind | null; model: string | null; profile: GuardProfile; createdAt: Instant; }
```
- `documents`: Ollama is reachable and the embedding model is in its list.
- `voiceKhmer`: `voice` is true and the Khmer Whisper folder is complete.
- `featureReasons`: why a flag is false, read from the AI service's `/capabilities`: `notInstalled` (not set up) or
  `notRunning` (installed, but Ollama or the search service does not answer; only `hostChat`, `documents`, `webSearch`).
  A missing key, or an older AI service without the map, counts as `notInstalled`.

### 4.12 Rules panel

```ts
type LocalizedText = { EN: string; KM: string };   // same uppercase keys as MessageDto.translations; KM falls back to EN

interface RulesDto {
  canSwitch: boolean;                 // false when the server setting GUARDRAIL_TOGGLES forbids switching
  disabled: string[];                 // ids currently off for this account; always [] while canSwitch is false
  groups: {
    id: 'SAFETY' | 'QUALITY' | 'PROTECTION';
    title: LocalizedText; description: LocalizedText;
    rules: { id: string; title: LocalizedText; description: LocalizedText; locked: boolean;
             lockedReason?: LocalizedText;            // present for locked rules only
             enabled: boolean }[];                    // false = switched off for this account
  }[];
  rulesVersion: string;
}
```
- The list is the AI service's rule catalogue (generated from `rules/` and the harness steps), never a copy kept by the
  server or the client. Rule ids are stable strings chosen by the AI service.
- An id stored for the account that is no longer in the catalogue, or is now locked, does not count as off.
- Every turn of the account is run with its `disabled` rules switched off, except Model Test cases (always every rule
  on) and while `canSwitch` is false (nothing is off). The AI service ignores locked and unknown ids on its side too.

### 4.13 Pages

A page is a document that the person and the AI write together. Its text is Markdown. Only the person's own save changes a page; everything the AI writes arrives as a proposal that the browser inserts when it is accepted. Endpoints are in §6.13.

**Rules**

- **R1 One writer.** `title`, `content` and `revision` of a page change only through `PATCH /api/pages/{id}` and restore. An AI result is a row in `page_proposals`. The browser inserts an accepted proposal and saves it.
- **R2 One AI job per page.** Every page turn holds lock `page:{pageId}`. A second turn gets `409 CONFLICT`.
- **R3 One pending group.** All PENDING proposals of a page share one `groupId`, at most 12. Another group gets `409 CONFLICT {currentState:'REVIEW'}`. "Try again" on one proposal of a group rejects that proposal and runs the same request again **with the same `groupId` and the same `part.index`**; it is not another group.
- **R4 A moved revision never drops an AI result.** The browser places a proposal by its anchor, or marks it STALE.
- **R5 Section rule.** A section starts at a line beginning `## ` outside code fences and ends before the next such line. Text before the first one is section 0. The title is its own field and is never a line of `content`. Import (a page made from a file): the file's Title style or first level-1 heading becomes the page title (`PageSourceTextDto.title`) and is not part of `text`; the body is shifted so that its top heading level becomes `## `. Level-1 headings are not produced in content (the editor has no level 1). A `# ` line that arrives anyway is kept as written and is not a section start.
- **R6** Sizes are UTF-8 bytes. No new error code is added for pages. Another person's page is `404 NOT_FOUND`.

**Storage** (`backend/src/main/resources/db/migration/V6__pages.sql`)

```sql
-- Pages: documents the person and the AI write together. Content is Markdown. Only the person's save changes title, content or revision.
CREATE TABLE pages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(200) NOT NULL,
  title_source VARCHAR(8) NOT NULL DEFAULT 'DEFAULT' CHECK (title_source IN ('DEFAULT','AI','USER')),
  content TEXT NOT NULL DEFAULT '',
  content_bytes INTEGER NOT NULL DEFAULT 0,
  word_count INTEGER NOT NULL DEFAULT 0,
  revision BIGINT NOT NULL DEFAULT 0,
  origin VARCHAR(12) NOT NULL CHECK (origin IN ('BLANK','CHAT','IMPORT','MESSAGE','COPY','TRANSLATION')),
  chat_id UUID NULL REFERENCES chats(id) ON DELETE SET NULL,
  source_document_id UUID NULL REFERENCES documents(id) ON DELETE SET NULL,
  source_message_id UUID NULL REFERENCES messages(id) ON DELETE SET NULL,
  source_filename VARCHAR(255) NULL,
  sources JSONB NOT NULL DEFAULT '[]'::jsonb,
  writing JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_pages_user ON pages(user_id, updated_at DESC);
CREATE INDEX idx_pages_chat ON pages(chat_id);
CREATE INDEX idx_pages_source_document ON pages(source_document_id);
CREATE INDEX idx_pages_source_message ON pages(source_message_id);

-- Earlier states of a page, kept so nothing the person wrote is lost.
CREATE TABLE page_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id UUID NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision BIGINT NOT NULL,
  title VARCHAR(200) NOT NULL,
  content TEXT NOT NULL,
  content_bytes INTEGER NOT NULL,
  reason VARCHAR(16) NOT NULL CHECK (reason IN ('AUTO','MANUAL','BEFORE_AI','AI_WRITE','BEFORE_RESTORE','IMPORT','CONFLICT')),
  label VARCHAR(80) NULL,
  group_id UUID NULL,   -- BEFORE_AI only: the proposal group it was saved for; one BEFORE_AI version per (page_id, group_id)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_page_versions_page ON page_versions(page_id, created_at DESC);
CREATE INDEX idx_page_versions_user ON page_versions(user_id);

-- An AI result waiting for the person's yes or no. The browser applies it; the server never writes it into a page.
CREATE TABLE page_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id UUID NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  turn_id UUID NULL REFERENCES harness_turns(id) ON DELETE SET NULL,
  group_id UUID NOT NULL,
  message_id UUID NULL REFERENCES messages(id) ON DELETE SET NULL,
  kind VARCHAR(12) NOT NULL CHECK (kind IN ('SECTION','EDIT','CONTINUE','TRANSLATE')),
  op VARCHAR(12) NULL,
  tone VARCHAR(12) NULL,
  instruction VARCHAR(500) NULL,
  anchor JSONB NOT NULL,
  part_index SMALLINT NULL,
  part_total SMALLINT NULL,
  section_id VARCHAR(8) NULL,
  text TEXT NOT NULL,
  title VARCHAR(200) NULL,
  join_mode VARCHAR(6) NOT NULL DEFAULT 'BLOCK' CHECK (join_mode IN ('BLOCK','INLINE')),
  auto_accept BOOLEAN NOT NULL DEFAULT false,
  status VARCHAR(8) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','REJECTED','STALE')),
  warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  model VARCHAR(100) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ NULL
);
CREATE INDEX idx_page_proposals_page ON page_proposals(page_id, status);
CREATE INDEX idx_page_proposals_user ON page_proposals(user_id);
CREATE INDEX idx_page_proposals_turn ON page_proposals(turn_id);
CREATE INDEX idx_page_proposals_message ON page_proposals(message_id);
```

Housekeeping deletes ACCEPTED, REJECTED and STALE proposals older than 7 days.

**Types**

```ts
type PageOrigin = 'BLANK'|'CHAT'|'IMPORT'|'MESSAGE'|'COPY'|'TRANSLATION';
type PageTitleSource = 'DEFAULT'|'AI'|'USER';
type PageVersionReason = 'AUTO'|'MANUAL'|'BEFORE_AI'|'AI_WRITE'|'BEFORE_RESTORE'|'IMPORT'|'CONFLICT';
type PageOp = 'IMPROVE'|'SHORTEN'|'EXPAND'|'GRAMMAR'|'TONE'|'CUSTOM';
type PageTone = 'FORMAL'|'FRIENDLY'|'SIMPLE'|'ACADEMIC';
type ProposalKind = 'SECTION'|'EDIT'|'CONTINUE'|'TRANSLATE';
type ProposalStatus = 'PENDING'|'ACCEPTED'|'REJECTED'|'STALE';
type PageWarning = 'SHORT'|'REPEATS'|'CHANGED_A_LOT'|'NO_SOURCES'|'MACHINE_TRANSLATED'|'TRUNCATED'|'LINKS_REMOVED';
type OutlineStatus = 'EMPTY'|'READY'|'FAILED'|'SKIPPED';
type PageKind = 'REPORT'|'ESSAY'|'ARTICLE'|'GUIDE'|'LETTER'|'EMAIL'|'CV'|'NOTES'|'STORY'|'OTHER';
type PageAnchor =
  | { kind:'RANGE'; quote:string; prefix:string; suffix:string; inline:boolean }
  | { kind:'CURSOR'; prefix:string; suffix:string }
  | { kind:'END' };
// quote = plain text of the target (blocks joined by a line break), 1-6000 chars. prefix/suffix = up to 64 chars of plain text just before/after.
// The server stores the anchor and checks shape and lengths only.
interface OutlineSection { title:string; brief:string; points:string[] }
interface OutlineItem extends OutlineSection { id:string; status:OutlineStatus; gist:string|null }   // id 's1', 's2', ...
interface PagePlan { kind:PageKind; single:boolean; length:'SHORT'|'NORMAL'|'LONG'; sections:{min:number;max:number}; topic:string; requestEnglish:string; requestLanguage:'EN'|'KM'; template:{ title:string; sections:OutlineSection[] } }
interface PageWriting { request:string; plan:PagePlan; title:string|null; items:OutlineItem[]; startedAt:Instant }
interface PageSource { n:number; kind:'WEB'|'DOC'; title:string; url:string|null; documentId:UUID|null }   // at most 50
interface PageProposalDto { id:UUID; pageId:UUID; groupId:UUID; turnId:UUID|null; messageId:UUID|null; kind:ProposalKind; op:PageOp|null; tone:PageTone|null; instruction:string|null; anchor:PageAnchor; part:{index:number;total:number}|null; sectionId:string|null; text:string; title:string|null; join:'BLOCK'|'INLINE'; autoAccept:boolean; status:ProposalStatus; warnings:PageWarning[]; model:string|null; createdAt:Instant; resolvedAt:Instant|null }
interface PageSummaryDto { id:UUID; title:string; titleSource:PageTitleSource; origin:PageOrigin; chatId:UUID|null; chatTitle:string|null; sourceDocumentId:UUID|null; sourceMessageId:UUID|null; sourceFilename:string|null; revision:number; contentBytes:number; wordCount:number; pendingProposals:number; writingProgress:{ready:number;total:number}|null; aiBusy:boolean; createdAt:Instant; updatedAt:Instant; documentCopy:PageDocumentCopy|null }   // documentCopy: the page's copy in Documents (POST /api/pages/{id}/document); null when never copied or that document was deleted
interface PageDocumentCopy { documentId:UUID; revision:number; upToDate:boolean }   // revision = the page revision the copy holds; upToDate = revision equals the page's current revision
interface PageDto extends PageSummaryDto { content:string; sources:PageSource[]; writing:PageWriting|null; proposals:PageProposalDto[]; limits:{maxContentBytes:number;maxVersions:number;maxPendingProposals:number} }   // proposals = PENDING and STALE
interface PageSaveResult { id:UUID; revision:number; contentBytes:number; updatedAt:Instant; versionCreated:boolean; historyFull:boolean }
interface PageVersionSummaryDto { id:UUID; pageId:UUID; revision:number; title:string; contentBytes:number; reason:PageVersionReason; label:string|null; createdAt:Instant }
interface PageVersionDto extends PageVersionSummaryDto { content:string }
interface PageSourceTextDto { documentId:UUID; filename:string; format:'MARKDOWN'|'TEXT'; title:string|null; text:string; lost:string[] }   // title = the Title style or first level-1 heading of the file, found on the server; the browser sends it to POST /api/pages
// lost entries, with an optional ':count': IMAGES, TEXT_BOXES, HEADERS_FOOTERS, FOOTNOTES, COMMENTS, TRACKED_CHANGES, FORMATTING, MERGED_CELLS, NESTED_TABLES, EQUATIONS, EMBEDDED_OBJECTS, FRONT_MATTER
interface PageLimits { maxContentBytes:number; maxPages:number; maxVersions:number; maxPendingProposals:number; ai:{ maxSections:number; sectionWords:number; partChars:{EN:number;KM:number}; maxParts:number; beforeChars:number; khmerEdits:boolean }|null }
interface PageInstruction { op:PageOp|'ADD_SECTION'|'CONTINUE'|'TRANSLATE'; tone?:PageTone; text:string; target:{ scope:'SELECTION'|'SECTION'|'PAGE'|'NEW_SECTION'|'CURSOR'; sectionIndex?:number; sectionTitle?:string; afterSection?:number|'END'; newTitle?:string; translateTo?:'EN'|'KM' }; runs:'PAGE_EDIT'|'PAGE_SECTION'|'PAGE_CONTINUE'|'TRANSLATE' }
interface PageRef { pageId:UUID|null; action:'CREATE'|'INSTRUCT'|'ASK_TARGET'|'NOT_CHANGED'|'LIMIT_REACHED'; instruction?:PageInstruction; groupId?:UUID }
interface PageFragment { text:string; title:string|null; gist:string|null; words:number; join:'BLOCK'|'INLINE'; truncated:boolean; unchanged:boolean; warnings:PageWarning[]; removedUrls:number }   // AI finalize data
```

`gist` is made by code (the first sentences of the section, cut to about 75 tokens), never by the model. In a `PAGE_SECTION` fragment, headings inside the section are written as `###` or deeper: the AI service re-ranks any other `##` heading to `###` and cuts the text only at a heading that equals the title of a later outline item. A `SECTION` proposal's `text` does **not** contain its heading line: `title` carries the heading and the browser writes `## {title}` when it inserts (the AI service removes a leading heading equal to the title). A proposal with `sectionId` carries anchor `{kind:'END'}` as a fallback only; the browser places it by outline order and ignores the anchor. `SuggestionDto.payload` of type `PAGE_SECTION` is `{ pageId, sectionIndex, title }` with `sectionIndex` as a string.

---

## 5. Server-Sent Events (SSE)

Used by: `POST /api/harness/turns`, `POST /api/harness/turns/{id}/approval`, `GET /api/jobs/{id}/events`.

Wire format (one event):
```
event: status
data: {"stage":"RETRIEVING"}

```
- `data` is always **one line** of JSON.
- Heartbeat: a comment line `: ping` every 15 seconds while the stream is open.
- The server **closes the stream after a terminal event**. Terminal events: `approval`, `blocked`, `abstained`, `prepared`, `done`, `cancelled`, `error`.
- If the stream closes without a terminal event, the client treats it as `STREAM_INTERRUPTED`: it calls `GET /api/harness/turns/{turnId}`; if the turn is terminal (`COMPLETED`, `BLOCKED`, `ABSTAINED`, `CANCELLED`, `EXPIRED`, `FAILED`) it reloads the chat messages (or the task's target), otherwise it shows "Connection lost" with a Retry button.
- Response headers: `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`, `Connection: keep-alive`.
- The client uses `fetch` + a stream reader (not `EventSource`, because these are `POST` requests).

### 5.1 Harness turn events

| Event | Data | Terminal | Meaning |
|---|---|---|---|
| `turn` | `TurnStartedEvent` | no | Always first. For MESSAGE it includes the saved user message. |
| `status` | `StatusEvent` | no | Progress for the UI (search steps, "Checking sources…"). `QUEUED` while a SERVER generation waits for a free slot; `detail` = the queue position as a string, e.g. `"2"`. `LOADING_MODEL` once before the first token when the host must load the model first (`detail` = the model, e.g. `"qwen3.5:9b"`). A web turn's `SEARCHING` / `READING` events may carry `web` (the search words, the results being read, one page starting or ending; pages are read in parallel, so page events interleave). The server passes on only the keys of `StatusEvent`, at most 8 results and 120 characters per title. |
| `sources` | `SourceDto[]` | no | Sources that the answer may cite (RAG/WEB). Sent before generation. |
| `tools` | `ToolResultDto[]` | no | Calculator/date results computed by code. |
| `approval` | `ApprovalEvent` | **yes** | Ask the user to approve/edit the web search query, then call `/approval`. |
| `blocked` | `BlockedEvent` | **yes** | Input guardrail blocked the request; for MESSAGE a refusal message is saved. |
| `abstained` | `AbstainedEvent` | **yes** | No relevant documents/results; the app answered "couldn't find" without calling the model. |
| `prepared` | `PreparedEvent` | **yes** | CLIENT generation: the browser must now generate and call `/complete`. |
| `token` | `TokenEvent` | no | SERVER generation: next piece of text (reasoning already removed). |
| `retry` | `RetryEvent` | no | SERVER generation: the previous attempt was invalid or empty and attempt N starts now. Clear the streamed text and show "Fixing the format…" (INVALID) or "Trying again…" (EMPTY). |
| `done` | `TurnResult` | **yes** | Final result of a SERVER generation: status COMPLETED, BLOCKED or ABSTAINED from the output pipeline, or FAILED when no valid output came after all attempts. Replace the streamed text with `message.content`. |
| `cancelled` | `{ turnId }` | **yes** | The turn ended `CANCELLED` (§6.4 `cancel`, or a Stop before any text) and nothing was saved. |
| `error` | `ErrorEvent` | **yes** | Failed. `retryable` tells the UI whether to show Retry. |

### 5.2 Job events (`GET /api/jobs/{id}/events`)

| Event | Data | Terminal |
|---|---|---|
| `progress` | `{ progress: number; stage: string; detail?: string }` | no |
| `done` | `JobDto` | yes |
| `error` | `ErrorEvent` | yes |

If the job is already finished when the client connects, the server sends `done` (or `error`) immediately.

Job `error.code` values (show `message`; it is already user-facing):
| Job type | Codes |
|---|---|
| `INGEST` | `SCANNED_PDF` (no selectable text; OCR not supported), `EMPTY_DOCUMENT`, `TOO_MANY_PAGES` (> 300), `PARSE_FAILED`, `EMBED_FAILED`, `FEATURE_UNAVAILABLE` (Documents not installed, or Ollama not running: `details: { feature, reason }`) |
| `IMAGE`, `VARIATION`, `BG_REMOVAL` | `GUARD_BLOCKED`, `FEATURE_UNAVAILABLE` (`details: { feature, reason }`) |
| any | `AI_SERVICE_UNAVAILABLE`, `AI_TIMEOUT`, `INTERNAL_ERROR` (`retryable: true` for the first two, and for `FEATURE_UNAVAILABLE` with `reason: notRunning`) |
A failed INGEST job also sets the document's `status = FAILED` and `error = message`; a cancelled INGEST job sets `status = FAILED` and `error = "Upload cancelled."`.
A failure that is not about the file while Documents are off becomes `FEATURE_UNAVAILABLE` with the reason the AI service
reports. The `error` event sent to a client that connects after the job ended has the same `code`, `message` and `details`.

---

## 6. Endpoints

Legend: **Auth** = requires login. All request bodies are JSON unless stated.

### 6.1 Auth (`AuthController`)

| Method | Path | Auth | Request | Success | Errors |
|---|---|---|---|---|---|
| POST | `/api/auth/register` | — | `{ name, email, password }` | `201 AuthResponse` + cookies | 400, 409 `EMAIL_TAKEN`, 429 |
| POST | `/api/auth/login` | — | `{ email, password }` | `200 AuthResponse` + cookies | 400, 401 `INVALID_CREDENTIALS`, 429 |
| POST | `/api/auth/refresh` | refresh cookie | — | `200 AuthResponse` + new cookies | 401 `REFRESH_INVALID` / `REFRESH_REUSED` |
| POST | `/api/auth/logout` | — | — | `204` (revokes the refresh token, clears `access_token`, `refresh_token` and `session_hint`) | — |
| GET | `/api/auth/me` | Auth | — | `200 MeResponse` | 401 |
| DELETE | `/api/users/me` | Auth | `{ password }` | `204` (deletes the account, all its data and files; clears cookies) | 401 `INVALID_CREDENTIALS` |
| GET | `/api/users/me/usage` | Auth | — | `200 { storageBytes, storageLimitBytes, chats, documents, images, pages, learningPaths }` (`storageBytes` = files + page text; `storageLimitBytes` = file quota + page quota) | — |
| GET | `/api/users/me/export` | Auth | — | `200 application/zip`, `Content-Disposition: attachment; filename=lumen-export-YYYY-MM-DD.zip`, streamed: `README.txt`, `data.json`, `chats/*.md`, `pages/*.md`. Never the password hash, tokens, providers, storage paths, original files or image files. | 429 `RATE_LIMITED` |

Validation: `name` 1–60 chars; `email` valid, ≤ 254 chars, stored lower-case; `password` 8–72 chars with at least one letter and one digit. New users get default settings (§4.3) with `timezone` from the optional header `X-Timezone` if valid.

### 6.2 Settings (`SettingsController`)

| Method | Path | Auth | Request | Success |
|---|---|---|---|---|
| GET | `/api/settings` | Auth | — | `200 SettingsDto` |
| PATCH | `/api/settings` | Auth | Partial `SettingsDto` (any subset of fields) | `200 SettingsDto`; 503 `FEATURE_UNAVAILABLE` when `defaultProviderId` is the HOST provider while host chat is off |
| PATCH | `/api/settings` (custom instructions) | Auth | `{ aboutMe?, howToAnswer? }` | `200 SettingsDto`. Absent or `null` = unchanged; trimmed; a blank text clears it (`null`). Over 1500 characters (code points) or a NUL character → 400 `VALIDATION_ERROR`. Untrusted user text: never logged; sent to the AI service in the prepare `user` block as `customInstructions: { aboutMe, howToAnswer } \| null` (null when neither is set, and always for a Model Test case). |

Validation: `temperature` null or 0.0–1.0; `timezone` must be a valid IANA zone; `defaultProviderId` must be one of the user's providers (null is rejected). `defaultProviderId` has no column of its own: GET returns the id of the user's provider with `isDefault = true` (or null if there is none), and PATCH with an id does exactly what `POST /api/providers/{id}/default` does.

### 6.3 Chats and messages (`ChatController`, `MessageController`)

| Method | Path | Auth | Request | Success | Notes |
|---|---|---|---|---|---|
| GET | `/api/chats?tab=CHAT&q=&projectId=&page=&size=` | Auth | — | `200 PageResponse<ChatDto>` | Sorted by `updatedAt` desc. `q` = case-insensitive title search; `projectId` = only that project's chats. |
| GET | `/api/chats/search?q=&tab=&page=&size=` | Auth | — | `200 PageResponse<ChatSearchHitDto>`; `ChatSearchHitDto = { chat: ChatDto, titleMatch: boolean, messageId: UUID \| null, snippet: string \| null, matchStart: number \| null, matchLength: number \| null }` | The caller's chats whose title or any message contains `q` (1–200 characters, trimmed, case-insensitive, `%` and `_` literal, any script incl. Khmer: plain substring, no word boundaries); `tab` optional (absent = both tabs); sorted by `updatedAt` desc; `size` 1–50 (a value outside is clamped: below 1 → 1, above 50 → 50; the response's `size` shows the value used). `messageId` / `snippet`: the chat's newest matching message, about 60 characters each side of the hit, whitespace runs as one space, `…` where cut; null when only the title matched. `matchStart` / `matchLength` in UTF-16 units inside `snippet` (null when the hit could not be placed). The message may be on a branch that is not the visible one. 400 `VALIDATION_ERROR`; 429 `RATE_LIMITED` (60/min). |
| POST | `/api/chats` | Auth | `{ tab, title?, documentIds? }` | `201 ChatDto` | `title` ≤ 80 chars; `documentIds` must be READY documents of the user. |
| GET | `/api/chats/{id}` | Auth | — | `200 ChatDto` | |
| PATCH | `/api/chats/{id}` | Auth | `{ title?, documentIds?, activeLeafId?, pinned?, projectId?, removeFromProject? }` | `200 ChatDto` | Setting `title` sets `titleSource = USER`. `activeLeafId` must be a message of this chat. `projectId` must be the user's project; `removeFromProject: true` takes the chat out of its project. |
| GET | `/api/projects` | Auth | — | `200 ProjectDto[]` | Newest first. |
| POST | `/api/projects` | Auth | `{ name }` (1–60) | `201 ProjectDto` | 429 `QUOTA_EXCEEDED` after 100 projects. |
| PATCH | `/api/projects/{id}` | Auth | `{ name }` | `200 ProjectDto` | |
| DELETE | `/api/projects/{id}` | Auth | — | `204` | Its chats are kept and leave the project. |
| DELETE | `/api/chats/{id}` | Auth | — | `204` | Deletes messages and turns of the chat. |
| GET | `/api/chats/{id}/messages` | Auth | — | `200 ChatMessagesResponse` | All messages of the chat (max 1000), ordered by `createdAt`. |
| POST | `/api/messages/{id}/translate` | Auth | `{ target: 'EN' \| 'KM' }` | `200 { messageId, target, text }` | Cached in `translations`; repeated calls return the cache. |
| POST | `/api/messages/{id}/feedback` | Auth | `{ rating: 1 \| -1, reason?: string }` | `204` | `reason` ≤ 500 chars. Overwrites earlier feedback. |

**Sending, regenerating and editing messages all go through the harness (§6.4).** There is no separate "send message" endpoint.

### 6.4 Harness turns (`HarnessController`)

| Method | Path | Auth | Request | Success |
|---|---|---|---|---|
| POST | `/api/harness/turns` | Auth | `HarnessTurnRequest` | `200 text/event-stream` (§5.1) |
| POST | `/api/harness/turns/{id}/approval` | Auth | `{ decision: 'APPROVE' \| 'EDIT', content?: string }` | `200 text/event-stream` (continues from `SEARCHING`) |
| POST | `/api/harness/turns/{id}/complete` | Auth | `CompleteTurnRequest` | `200 TurnResult` |
| POST | `/api/harness/turns/{id}/cancel` | Auth | optional `CancelTurnRequest` | `200 CancelTurnResponse` — `CANCELLED`/`FAILED` immediately, or `FINALIZING` when a partial MESSAGE answer is being saved (the open stream then delivers `done`) |
| GET | `/api/harness/turns/{id}` | Auth | — | `200 TurnDto` |

Errors before the stream starts are normal JSON errors (400/404/409/429/503). Once the stream has started, errors arrive as an `error` event.

#### Per-task request rules

| Task | Required fields | `taskInput` | `target` | `done.data` / result |
|---|---|---|---|---|
| `MESSAGE` | `chatId`, and exactly one of `content`, `regenerateOf`, `answerOf` (`editOf` requires `content`) | — | — | `message: MessageDto` |
| `TITLE` | — | — | `{ type: CHAT, id }` | `{ title: string \| null }` (a usable title is also saved on the chat, `titleSource = AI`; null = the AUTO title stays) |
| `IMAGE_CLARIFY` | — | `{ request: string (1–500) }` | `{ type: IMAGE_SESSION, id }` | `ImageClarifyResult` |
| `IMAGE_PROMPT` | — | `{ request: string, answers: Record<string,string>, style?: string }` | `{ type: IMAGE_SESSION, id }` | `ImagePromptResult` |
| `LEARN_QUESTION` | — | — | `{ type: LEARNING_PATH, id }` (state INTERVIEWING) | `LearningPathDto` (with a new pending question, or `nextAction = PLAN`) |
| `LEARN_PLAN` | — | — | `{ type: LEARNING_PATH, id }` (state PLANNING) | `LearningPathDto` (state AWAITING_APPROVAL) |
| `LEARN_STEP` | — | — | `{ type: LEARNING_STEP, id }` (step not LOCKED, content `EMPTY` or `FAILED`) | `LearningStepDto` (content READY) |
| `QUIZ` | — | `{ count?: 3 \| 4 \| 5 }` (default 5) | `{ type: LEARNING_STEP, id }` (content READY) | `QuizDto` |
| `EVAL_CASE` | — | `{ caseId: string }` (a case of the run with no result yet, or only an error result) | `{ type: EVAL_RUN, id }` (run RUNNING) | `EvalResultDto` |
| `PAGE_OUTLINE` | — | `{}` | `{ type: PAGE, id }` | `{ pageId, writing }` (§6.13) |
| `PAGE_SECTION` | — | `{ sectionId, before, groupId }` or `{ section: { title?, about }, anchor, before, groupId, messageId? }` | `{ type: PAGE, id }` | `{ pageId, proposal, unchanged, writing }` (§6.13) |
| `PAGE_EDIT` | — | `{ op, tone?, instruction?, text, before, after, sectionHeading?, anchor, part?, groupId, messageId? }` | `{ type: PAGE, id }` | `{ pageId, proposal \| null, unchanged }` (§6.13) |
| `PAGE_CONTINUE` | — | `{ before, nextHeading?, sectionHeading?, anchor, groupId, messageId? }` | `{ type: PAGE, id }` | `{ pageId, proposal, unchanged }` (§6.13) |

Rules:
1. `MESSAGE` with `regenerateOf`: creates a new assistant message as a sibling of the regenerated one (same parent user message). No new user message.
2. `MESSAGE` with `editOf`: saves a new user message as a sibling of `editOf` (same parent) with the new `content`, then answers it.
3. `webSearch: true` is only allowed when the chat's tab is `CHAT`; for `DOCS` it is ignored.
4. A turn uses the provider given by `providerId`. Host-only tasks: none of the harness tasks are host-only; image **generation** is (§6.7).
5. A turn expires 10 minutes after creation (`expiresAt`). `expiresAt` moves to now + 10 minutes when the turn enters `READY`, when a search query is approved, and on every new attempt. A `PREPARING`, `AWAITING_APPROVAL` or `READY` turn past `expiresAt` becomes `EXPIRED`. A MESSAGE turn that ends `EXPIRED`, `FAILED` or `CANCELLED` saves **no** assistant message. **Retry** repeats the failed request without duplicating anything: if the failed turn was a regenerate, Retry sends the same `regenerateOf` (the earlier answer is still there); otherwise the user message stays without an answer, the UI shows "No answer saved" + Retry, and Retry sends `answerOf` = that user message's id (no `content`). The same Retry is used after `error` events and `FAILED` results.
6. Open turns (`PREPARING`, `AWAITING_APPROVAL`, `READY`, `GENERATING`, `FINALIZING`) hold a lock: one per chat for `MESSAGE`; one per learning path for `LEARN_QUESTION`, `LEARN_PLAN`, `LEARN_STEP` and `QUIZ` (a step's lock is its path); one per Model Test run for `EVAL_CASE`; one per page (lock `page:{id}`) for `PAGE_OUTLINE`, `PAGE_SECTION`, `PAGE_EDIT` and `PAGE_CONTINUE`. `TITLE`, `IMAGE_CLARIFY` and `IMAGE_PROMPT` take no lock. A second turn for a locked item returns `409 CONFLICT` ("Another request for this item is still running.").

#### `POST /api/harness/turns/{id}/complete` (CLIENT generation only)
- Checks in this order: turn `EXPIRED`, or `READY` with `expiresAt` passed (it is marked `EXPIRED`) → `410 TURN_EXPIRED`; any other terminal status → `409 TURN_ALREADY_COMPLETED`; not `READY` → `409 TURN_NOT_READY`; `attempt` differs → `409 TURN_NOT_READY`.
- If the output pipeline itself fails (AI service unreachable or timing out, or an unexpected error while saving), the turn becomes `FAILED` with that `errorCode` and the request answers with the error (`503 AI_SERVICE_UNAVAILABLE`, `504 AI_TIMEOUT` or `500 INTERNAL_ERROR`); the lock is released, so Retry works at once.
- Body limit 32 KB of `content` → `413 PAYLOAD_TOO_LARGE`.
- The server runs the full output pipeline (HARNESS.md §9) and returns the same `TurnResult` that `done` would carry (`200`), or `422 SCHEMA_INVALID` when another attempt is needed.
- `finishReason = ABORTED` (user pressed Stop): MESSAGE with visible text saves the partial answer with status `STOPPED` (`TurnResult.status = COMPLETED`); MESSAGE whose text is empty after reasoning removal → turn `CANCELLED`, `200 TurnResult { status: CANCELLED }`, never a retry; other tasks → `409 CONFLICT` and the turn becomes `CANCELLED` (the browser should call `cancel` instead).

#### `POST /api/harness/turns/{id}/cancel`
- `reason = USER` (default): `PREPARING`, `AWAITING_APPROVAL`, `READY` → `CANCELLED` at once; an open stream receives `cancelled`. `GENERATING` (SERVER): generation is stopped; a MESSAGE with partial text is finalized with `finishReason = ABORTED` and saved as `STOPPED` (response status `FINALIZING`, the stream then receives `done`); otherwise → `CANCELLED` (`cancelled` event).
- `reason = CLIENT_ERROR` (the browser's model failed): accepted only while the turn is `READY` (otherwise `409 CONFLICT`); the turn becomes `FAILED` with `errorCode` = `errorCode` (default `PROVIDER_ERROR`, max 40 characters). Use this instead of leaving the turn open, so the chat is not locked until expiry.
- `FINALIZING` → `409 CONFLICT` (the result is about to arrive); terminal → `409 TURN_ALREADY_COMPLETED`.

#### Turn outcomes
| What happened | Turn status | MESSAGE | Other tasks | Client receives |
|---|---|---|---|---|
| Input blocked (`BLOCK`) or support needed (`SUPPORT`) at prepare | `BLOCKED` | assistant message: status `BLOCKED` (BLOCK) or `COMPLETE` with `meta.guard.action = SUPPORT` | nothing applied | `blocked` |
| No evidence at prepare | `ABSTAINED` | assistant message `ABSTAINED` | — (MESSAGE only) | `abstained` |
| Output accepted | `COMPLETED` | assistant message `COMPLETE` (`STOPPED` if `finishReason = ABORTED`) | result applied, `data` filled | `done` / `200 TurnResult` |
| Output replaced by guardrails (`REPLACE`) or support text (`SUPPORT`) | `BLOCKED` | assistant message `BLOCKED` (REPLACE) or `COMPLETE` + `SUPPORT` | nothing applied; `notice` = refusal/support text; `guardAction` set | `done` / `200 TurnResult` |
| Page task: output replaced or blocked by guardrails (`REPLACE`, `BLOCK`, `SUPPORT`), or a `PAGE_EDIT` / `PAGE_CONTINUE` request refused before the model runs (too long, Khmer on a model that is not Khmer-native, only code or tables: `blocked` event with category `page_limit`, the fixed text in `blocked.refusal`, no proposal; not a safety block) | `BLOCKED` | — (not a MESSAGE) | nothing applied; `notice` set; a `PAGE_SECTION` turn with `sectionId` sets that outline item to `FAILED` (so "Continue writing" does not repeat the same blocked section) | `done` / `200 TurnResult` |
| Page task: the page was deleted, or another group of proposals is pending, before apply | `CANCELLED` | — | nothing applied | `cancelled` |
| Model used the abstain sentence (RAG/WEB) | `ABSTAINED` | assistant message `ABSTAINED` | — | `done` / `200 TurnResult` |
| Invalid or empty output, attempts left | back to `READY` (CLIENT) / `GENERATING` (SERVER), `attempt + 1` | — | — | `422 SCHEMA_INVALID` (CLIENT); SERVER: `retry` event, then the next attempt streams |
| Invalid or empty output, no attempts left | `FAILED` | no assistant message | nothing applied (LEARN_STEP: content `FAILED`; a `PAGE_SECTION` with `sectionId`: the outline item is `FAILED`) | `done` / `200 TurnResult { status: FAILED, notice }` |
| Stop with no text, or `cancel` | `CANCELLED` | no assistant message | nothing applied | `cancelled` / `200 TurnResult { status: CANCELLED }` |
| Browser model error (`cancel` with `CLIENT_ERROR`), AI/provider error (also during the output pipeline), stuck > 15 min | `FAILED` | no assistant message | LEARN_STEP: content `FAILED`; EVAL_CASE: error result | `error` (if a stream is open) / the error response of `complete` |
| Expiry | `EXPIRED` | no assistant message | EVAL_CASE: error result `TURN_EXPIRED` | — (`complete` → `410`) |

Refusal, support and abstain texts are prepared texts from `rules/guardrails.yaml` (never machine-translated) and always follow the user's output language: MESSAGE uses the Language rule of §4.4 (`content`, `originalContent`, `translations`); every other place (`notice`, `GUARD_BLOCKED.refusal`, `BlockedEvent.refusal`) uses Khmer when `settings.outputLanguage = KM`, else English.

#### Output retry (`422 SCHEMA_INVALID`)
Every task except `EVAL_CASE` (Model Test grades the first output as it is) and `TITLE` (an empty or unusable title simply keeps the AUTO title: `COMPLETED` with `data = { title: null }`) gets up to 3 attempts; a page task may have its own maximum set in `rules/harness.yaml` (`attemptsLeft` is always the authority for the client). `reason = INVALID`: JSON tasks (`IMAGE_CLARIFY`, `IMAGE_PROMPT`, `LEARN_QUESTION`, `LEARN_PLAN`, `QUIZ`, `PAGE_OUTLINE`) fail schema or semantic checks, or a `LEARN_STEP` lesson misses a required heading. `reason = EMPTY`: the output is empty after reasoning removal (never when `finishReason = ABORTED`). Example:
```json
{
  "status": 422, "code": "SCHEMA_INVALID",
  "message": "The model returned an invalid answer. Retrying…",
  "details": {
    "reason": "INVALID",
    "errors": ["$.steps: expected at least 4 items, got 2"],
    "attemptsLeft": 2,
    "repairMessages": [
      { "role": "assistant", "content": "<the invalid output, max 2000 chars>" },
      { "role": "user", "content": "Your answer was not valid JSON for the required schema. Problems: $.steps: expected at least 4 items, got 2. Return only corrected JSON." }
    ]
  }
}
```
The client appends `repairMessages` to the prepared `messages`, generates again and calls `complete` with `attempt + 1`. When the third attempt also fails, the turn becomes `FAILED` and the response is `200 TurnResult { status: 'FAILED', notice: "This model couldn't produce a valid result. Try again or choose another model." }`. For SERVER generation the backend does the same retries itself and finally sends `done` with that `TurnResult`.

### 6.5 Providers (`ModelProviderController`)

| Method | Path | Auth | Request | Success | Errors |
|---|---|---|---|---|---|
| GET | `/api/providers` | Auth | — | `200 ProviderDto[]` | |
| GET | `/api/providers/catalog` | Auth | — | `200 ProviderCatalogDto` | |
| POST | `/api/providers` | Auth | `{ name, kind, baseUrl?, model, apiKey?, makeDefault? }` | `201 ProviderDto` | 400, 422 `URL_NOT_ALLOWED`, 503 `FEATURE_UNAVAILABLE` (REMOTE_URL disabled) |
| PATCH | `/api/providers/{id}` | Auth | `{ name?, baseUrl?, model?, apiKey? }` | `200 ProviderDto` | HOST: only `name` changes; another `model` → 400 (every installed model has its own row) |
| DELETE | `/api/providers/{id}` | Auth | — | `204` | 409 `CANNOT_DELETE_HOST` (a HOST row whose model is installed; one with `available = false` can be deleted) |
| POST | `/api/providers/{id}/default` | Auth | — | `200 ProviderDto` | 503 `FEATURE_UNAVAILABLE` for HOST while host chat is off, or when its model is not installed (`details {feature:'hostChat', reason:'notInstalled', model}`) |
| POST | `/api/providers/{id}/test-result` | Auth | `{ ok, checks: {name, ok, message}[], modelInfo?: {name, family?, parameterSize?, quantization?, contextLength?} }` | `200 ProviderDto` | 409 for HOST/REMOTE_URL |
| POST | `/api/providers/{id}/test` | Auth | — | `200 ProviderDto` | 409 for BROWSER/LOCAL_OLLAMA; 503 `FEATURE_UNAVAILABLE` for HOST while host chat is off or its model is not installed |

Rules:
- `kind = HOST` cannot be created by the client. **One HOST row per chat model installed on the host** (the AI service's `hostChatModels`: Ollama models whose capabilities include chat; embedding-only models are never listed). On `GET /api/providers` the backend adds a row for every installed model the user has none for (`name` = the model's own name, `model` = its tag, its own `modelProfile` from the AI service's profile call for that model) and removes the row of a model that is no longer installed, unless a turn or a Model Test run used it: such a row is kept with `available = false` (status `FAILED`, `lastTestMessage` says how to install it again, `features` all false) and can be deleted. `"x"` and `"x:latest"` are the same model. A row made before this change named `"Host model"` is renamed to its model. While host chat is off or the AI service is down the rows stay as they are. The AI service's default model's row is the default of a new account; a default that can no longer answer moves to that row, else to the first row that can answer.
- A HOST row runs its own `model`: a turn, a regenerate with another provider, a page task and a Model Test run all use the row named by `providerId`. A HOST row whose model is not installed → `503 FEATURE_UNAVAILABLE` `details {feature:'hostChat', reason:'notInstalled', model}` (at turn creation, or as an `error` event if the model disappears mid-turn). The host's Ollama keeps one large model in memory: the first answer after a switch waits for the model to load, shown by the `status` event `LOADING_MODEL` (`detail` = the model).
- `kind = BROWSER`: `model` must be one of `catalog.browser.models[].id` or `.fallbackId`; the backend always stores the entry's `id`. The browser chooses the build (q4f16 or the q4f32 fallback) each time it loads the model, from the GPU it is running on (FRONTEND.md §3.5). `baseUrl` must be null.
- `kind = LOCAL_OLLAMA`: `baseUrl` must be `http://localhost:<port>` or `http://127.0.0.1:<port>` (default port 11434). `model` = Ollama tag, 1–100 chars, pattern `^[a-zA-Z0-9._:/-]+$`.
- `kind = REMOTE_URL` (only if `HARNESS_REMOTE_URL_ENABLED=true`): `baseUrl` must be `https://`, pass the URL safety check (GUARDRAILS.md §9), and `apiKey` 1–500 chars is encrypted at rest.
- The first provider a user creates becomes the default automatically.

### 6.6 Documents and jobs (`DocumentController`, `JobController`)

| Method | Path | Auth | Request | Success | Errors |
|---|---|---|---|---|---|
| POST | `/api/documents` | Auth | `multipart/form-data` field `file` | `201 UploadResponse` | 413, 415, 429 `QUOTA_EXCEEDED`, 503 `FEATURE_UNAVAILABLE` (documents not installed or not running) |
| GET | `/api/documents?page=&size=` | Auth | — | `200 PageResponse<DocumentDto>` | |
| GET | `/api/documents/{id}` | Auth | — | `200 DocumentDto` | |
| GET | `/api/documents/{id}/file` | Auth | — | `200` original file, `Content-Disposition: inline` | |
| GET | `/api/documents/{id}/text?page=` | Auth | — | `200 DocumentTextDto` (extracted text of one page; all text if no pages) | |
| GET | `/api/documents/{id}/chunks/{chunkId}` | Auth | — | `200 ChunkDto` | |
| DELETE | `/api/documents/{id}` | Auth | — | `204` (deletes file, chunks, chat links) | |
| GET | `/api/jobs/{id}` | Auth | — | `200 JobDto` | |
| GET | `/api/jobs/{id}/events` | Auth | — | `200 text/event-stream` (§5.2) | |
| POST | `/api/jobs/{id}/cancel` | Auth | — | `200 JobDto` | 409 if already finished |

Upload rules: allowed types `application/pdf`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `text/plain`, `text/markdown` (by extension `.pdf .docx .txt .md` **and** content sniffing); max 25 MB; max 300 pages. The filename is sanitized (BACKEND.md §9.3).
The same file again (same SHA-256 for this user): a READY copy is returned with `duplicate: true` and `jobId: null`; a FAILED copy is indexed again (status back to `UPLOADED`, a new INGEST job, `duplicate: false`, no quota check); otherwise a new document is stored.

### 6.7 Images (`ImageController`, `FileController`)

| Method | Path | Auth | Request | Success | Errors |
|---|---|---|---|---|---|
| GET | `/api/image-sessions?page=&size=` | Auth | — | `200 PageResponse<ImageSessionDto>` | |
| POST | `/api/image-sessions` | Auth | `{ title? }` | `201 ImageSessionDto` | |
| PATCH | `/api/image-sessions/{id}` | Auth | `{ title }` | `200 ImageSessionDto` | |
| DELETE | `/api/image-sessions/{id}` | Auth | — | `204` (deletes its images) | |
| GET | `/api/images?sessionId=&page=&size=` | Auth | — | `200 PageResponse<ImageDto>` (newest first) | |
| POST | `/api/images/generate` | Auth | `GenerateImagesRequest` | `202 { jobId }` | 400 `GUARD_BLOCKED`, 503 `FEATURE_UNAVAILABLE`, 429 |
| POST | `/api/images/{id}/variations` | Auth | `{ count: 1–4 }` | `202 { jobId }` | 503, 429 `RATE_LIMITED` / `QUOTA_EXCEEDED` |
| POST | `/api/images/{id}/remove-background` | Auth | — | `202 { jobId }` | 503, 429 `QUOTA_EXCEEDED` |
| DELETE | `/api/images/{id}` | Auth | — | `204` | |
| GET | `/api/files/images/{id}` | Auth | — | `200 image/png` (`Cache-Control: private, max-age=31536000, immutable`) | |

The job result (`JobDto.result`) for IMAGE/VARIATION/BG_REMOVAL is `{ images: ImageDto[] }`. Clarify and prompt rewriting are harness tasks (§6.4) and work with every provider. **Generation and variations need `status.ai.features.images`** (host AI service in the `full` profile); **background removal needs `status.ai.features.bgRemoval`** (on in both profiles; it works on images already in the gallery). When a feature is off its endpoint returns `503 FEATURE_UNAVAILABLE`.

### 6.8 Voice (`VoiceController`, `VoiceWebSocketHandler`)

| Method | Path | Auth | Request | Success |
|---|---|---|---|---|
| POST | `/api/voice/token` | Auth | — | `200 { token, expiresAt }` (single use, 60 s) or `503 FEATURE_UNAVAILABLE` (voice not installed; `details: { feature: "voice", reason }`) |
| WS | `/ws/voice?token=<token>` | token | binary + JSON frames (below) | — |
| POST | `/api/voice/tts` | Auth | `{ text: string (1–1000), lang: 'EN' \| 'KM' }` | `200 audio/wav` or `503 FEATURE_UNAVAILABLE` |

WebSocket protocol (`/ws/voice`, same origin, `wss://` in production; Next.js rewrites do not proxy WebSockets, so the frontend connects to `NEXT_PUBLIC_WS_URL`):
1. Client → `{"type":"start","lang":"EN"|"KM"|"AUTO","sampleRate":16000}` (text frame).
2. Server → `{"type":"ready"}`.
3. Client → binary frames: 16-bit little-endian mono PCM at 16 kHz, 512 samples (1024 bytes) per frame.
4. Server → `{"type":"partial","text":"..."}` about once per second while speech continues; `{"type":"final","text":"...","language":"en"}` after ~0.8 s of silence; `{"type":"error","code":"...","message":"...","details"?:{"feature":"...","reason":"..."}}` with `code` = `VOICE_BUSY` (all transcription slots in use; try again), `FEATURE_UNAVAILABLE` (voice off on this server; `details` as in §3.1, `feature` = `voice` or `voiceKhmer`) or `INTERNAL_ERROR`. `lang: "KM"` without the Khmer model gets the `voiceKhmer` frame before `ready` and the server closes; in `AUTO`, an utterance detected as Khmer without the Khmer model gets the `voiceKhmer` frame and the socket stays open (the next utterance is detected again).
5. Client → `{"type":"stop"}` to finish early (server sends a `final` for any buffered speech, then closes).
Limits: 60 s per utterance, 5 min per connection, 1 connection per user; the server closes with code 1008 on violation.

### 6.9 Learning (`LearningController`, `QuizController`)

| Method | Path | Auth | Request | Success | Errors |
|---|---|---|---|---|---|
| GET | `/api/learning-paths?page=&size=` | Auth | — | `200 PageResponse<LearningPathDto>` | |
| POST | `/api/learning-paths` | Auth | `{ goal: string (3–200) }` | `201 LearningPathDto` (`INTERVIEWING`, `nextAction = ASK`) | 400 `GUARD_BLOCKED` |
| GET | `/api/learning-paths/{id}` | Auth | — | `200 LearningPathDto` | |
| DELETE | `/api/learning-paths/{id}` | Auth | — | `204` | |
| POST | `/api/learning-paths/{id}/answers` | Auth | `{ answer: string (1–300) }` | `200 LearningPathDto` | 409 if no pending question |
| POST | `/api/learning-paths/{id}/skip-interview` | Auth | — | `200 LearningPathDto` (`PLANNING`, `nextAction = PLAN`) | 409 |
| PUT | `/api/learning-paths/{id}/plan` | Auth | `{ plan: PlanDto }` | `200 LearningPathDto` | 409 unless `AWAITING_APPROVAL`; 400 if plan breaks schema rules |
| POST | `/api/learning-paths/{id}/approve` | Auth | — | `200 LearningPathDto` (`ACTIVE`, steps created, step 1 `CURRENT`) | 409 |
| POST | `/api/learning-paths/{id}/restart` | Auth | — | `200 LearningPathDto` (`INTERVIEWING`, cleared) | |
| GET | `/api/learning-steps/{id}` | Auth | — | `200 LearningStepDto` | |
| GET | `/api/learning-steps/{id}/quizzes` | Auth | — | `200 QuizDto[]` | |
| POST | `/api/quizzes/{id}/submit` | Auth | `{ answers: (number \| null)[] }` | `200 QuizResultDto` | 400 if length ≠ question count |
| GET | `/api/learning-paths/{id}/mistakes` | Auth | — | `200 { pathId, items: [{ quizId, stepId, stepPosition, stepTitle, question, options: string[], chosenIndex: number \| null, answerIndex, explanation, evidence, attemptedAt }] }`: the wrong answers of submitted attempts only (an unanswered question counts as wrong), in step order then attempt order. Reads only; practice is graded in the browser and never calls submit. | 404 (another person's path) |
| GET | `/api/learning/stats` | Auth | — | `200 { timezone, streakDays, activeDays: string[] (YYYY-MM-DD, last 84 days), quizzesPassedThisWeek, weakSteps: [{ pathId, pathTitle, stepId, stepTitle, bestScore }] }`. A study day is a day with a quiz attempt, day borders in `user_settings.timezone`; the streak counts back from today, or from yesterday while today has no attempt yet; the week starts on Monday. `weakSteps`: at most 3 attempted steps with a best score below 1, lowest first; `pathTitle` is the plan title, else the goal. | — |

State machine (backend enforces; `nextAction` tells the frontend what to do next):

| State | `nextAction` | Frontend does | Moves to |
|---|---|---|---|
| `INTERVIEWING`, no pending question | `ASK` | Run harness task `LEARN_QUESTION` | same state with pending question, or `PLANNING` if the model returns `done` |
| `INTERVIEWING`, pending question | `NONE` | Show question; user answers → `POST /answers` | after answer: `ASK`, or `PLANNING` when level+outcome+time are answered or 5 questions were asked |
| `PLANNING` | `PLAN` | Run harness task `LEARN_PLAN` | `AWAITING_APPROVAL` |
| `AWAITING_APPROVAL` | `APPROVE` | Show plan card; user edits (`PUT /plan`) and approves (`POST /approve`) | `ACTIVE` |
| `ACTIVE` | `STUDY` | For the opened step with `contentStatus = EMPTY`, run `LEARN_STEP`; after reading, run `QUIZ`; submit answers | `COMPLETED` when every step is `DONE` |
| `COMPLETED` | `NONE` | Show summary | — |

Quiz rules: a step becomes `DONE` and the next step `CURRENT` when a quiz score ≥ 0.7; `bestScore` keeps the maximum; unlimited retakes (each retake = new QUIZ task).

### 6.10 Model Test (`EvalController`)

| Method | Path | Auth | Request | Success |
|---|---|---|---|---|
| GET | `/api/evals/suites` | Auth | — | `200 EvalSuiteDto[]` |
| POST | `/api/evals/runs` | Auth | `{ providerId, suite: 'core', mode: EvalMode }` | `201 EvalRunDto` (`caseIds` in run order); 503 `FEATURE_UNAVAILABLE` (documents off, or a HOST provider while host chat is off) |
| GET | `/api/evals/runs?providerId=&page=&size=` | Auth | — | `200 PageResponse<EvalRunDto>` |
| GET | `/api/evals/runs/{id}` | Auth | — | `200 EvalRunDetailDto` |
| POST | `/api/evals/runs/{id}/cancel` | Auth | — | `200 EvalRunDto` |
| GET | `/api/evals/suites/{id}/cases` | Auth | — | `200 EvalCaseDto[]` (the question and a short expectation per case); 404 unknown suite |
| GET | `/api/evals/models` | Auth | — | `200 EvalModelRankDto[]`: the best COMPLETED FULL run per provider + model + suite + suite version (newer wins a tie), ranked only within one suite version (`rank` 1 = best); `runs` counts that model's Full runs, `rulesVersions` lists their rules versions. Quick runs are never ranked. |
| GET | `/api/metrics/summary?from=&to=` | Auth | — | `200 { from, to, models: [{ model, providerKind, turns, avgTokensPerSec, avgTtftMs, pipelines: { CHAT, RAG, WEB }, grounding: { checked, grounded, partial, ungrounded }, abstained, structuredRetries, failed, guardActed, feedback: { up, down } }] }`: how each model did in real use, numbers only (never message text), from `turn_metrics` of the caller without `EVAL_CASE` turns. `from`/`to`: ISO instant or date (UTC; a `to` date includes that day); default the last 30 days; at most 180 days. `checked` = grounded + partial + ungrounded; `abstained` = turns ending ABSTAINED; `structuredRetries` = turns with `json_attempts > 1`; `failed` = FAILED or EXPIRED; `guardActed` = an input or output guard action of SAFE_COMPLETE, SUPPORT, REPLACE or BLOCK. `feedback` counts thumbs on answers made in the range, by the answer's `meta.model`; a model with thumbs but no turns in the range has `turns: 0`. | 400 bad range |

Running a test: the frontend loops over `caseIds` and, for each case that has no result yet, runs a harness turn with `task = EVAL_CASE`, `target = { type: EVAL_RUN, id }`, `taskInput = { caseId }`. Each turn's result is an `EvalResultDto`. Cases run one at a time. If a case's turn ends `FAILED` or `EXPIRED`, the **backend** stores an error result for it (`passed = false`, `error` = the code); the frontend retries such a case once (a new turn replaces the error result) and then moves on. `completedCases` = number of distinct cases with a result. When every case has a result the backend computes the scores and sets `COMPLETED` (error results count as failed). If 5 error results are stored the run becomes `FAILED` ("The model stopped answering") and keeps its partial results. Pausing = the frontend stops looping; the run stays `RUNNING` and can be resumed from the Model Test page.

### 6.11 System and admin

| Method | Path | Auth | Success |
|---|---|---|---|
| GET | `/api/system/status` | Auth | `200 SystemStatusDto` (cached 10 s) |
| GET | `/api/admin/stats` | ADMIN | `200 { users, chats, messages, documents, turnsToday, guardEventsToday, avgFeedback }` |
| GET | `/api/admin/guard-events?page=&size=&stage=&category=` | ADMIN | `200 PageResponse<GuardEventDto>` |
| GET | `/api/admin/feedback?page=&size=&rating=` | ADMIN | `200 PageResponse<{ messageId, rating, reason, createdAt, excerpt }>` |
| POST | `/api/admin/reload-rules` | ADMIN | `200 { rulesVersion: string, loadedAt: Instant }`; `422 RULES_INVALID { errors }` if the new rules fail validation (the old rules stay active) |

### 6.12 Rules panel (`RulesController`)

| Method | Path | Auth | Request | Success | Errors |
|---|---|---|---|---|---|
| GET | `/api/rules` | Auth | — | `200 RulesDto` (§4.12) | `503 AI_SERVICE_UNAVAILABLE` (no catalogue without the AI service) |
| PATCH | `/api/rules` | Auth | `{ disabled: string[] }` (the whole list, ≤ 500 ids of ≤ 100 chars; `[]` turns everything back on; repeats are dropped) | `200 RulesDto` | `403 FORBIDDEN` when `GUARDRAIL_TOGGLES` is false (checked first); `400 VALIDATION_ERROR` for an unknown or locked id, `details: { fields: { disabled }, unknown: string[], locked: string[] }`; `503 AI_SERVICE_UNAVAILABLE` |

### 6.13 Pages (`PageController`)

All endpoints need login. Unsafe methods need `Origin` = `PUBLIC_URL` (§2). Types are in §4.13. Another person's page, chat, document or message is `404 NOT_FOUND`.

**Endpoints**

- `GET /api/pages?q=&chatId=&page=0&size=30` gives `PageResponse<PageSummaryDto>`, newest edit first, no `content`. `q` is a case-insensitive title substring; `%`, `_` and backslash in `q` are plain characters.
- `POST /api/pages { title?, content?, wordCount?, sources?, chatId?, sourceDocumentId?, sourceMessageId?, copyOf?, translationOf? }` gives `201 PageDto`. Origin: `copyOf` COPY (the server copies the content, `sources` and `wordCount`, not `chatId`; the title is the request's `title` when given, else `{title} (copy)` cut to 200 and the source's `titleSource` is kept; no history), `translationOf` TRANSLATION, `sourceDocumentId` IMPORT (a PDF is 415; sets `source_filename`; writes an IMPORT version), `sourceMessageId` MESSAGE, else BLANK. Title default `Untitled`. Errors: `413 {maxBytes, bytes}`, `429 QUOTA_EXCEEDED {quota:'pages' or 'pageStorage', limit}` (`limit` is a count for `pages` and bytes for `pageStorage`), 404. `wordCount`: when the browser sends none, the server counts whitespace-separated words (restore counts the same way). `sources`: at most 50; `n` 1 to 999 and unique; `kind` WEB or DOC; `title` at most 500 characters; `url` http(s) or null; `documentId` a UUID or null; only these keys are stored. Bucket `pages.create`.
- `GET /api/pages?origin=CHAT,MESSAGE`: optional comma list of `PageOrigin` (repeating the parameter works too); only pages made those ways; absent = every origin; an unknown value is `400`. "Written by Lumen" = `CHAT` (a chat asked for a page) and `MESSAGE` ("Open as a page" and "make me a document" of an answer); both keep `chatId`. Combines with `q` and `chatId`.
- `POST /api/pages/{id}/document` (no body) copies the page's saved Markdown (`# title`, the content, its sources list as in the `.md` export; pending proposals are never in it) into the person's Documents as `{title}.md` (`text/markdown`), indexed like an uploaded `.md` (ingest job, chunks, embeddings, file quota). It is a copy, not a live link. `201 DocumentDto` the first time; again when the page changed since: the same document gets the new text and is indexed again (`200 DocumentDto`, same `id`, status back to `UPLOADED`, chats that use it keep it); unchanged: `200` with the existing document. The browser follows indexing with `GET /api/documents/{id}`. Not refused while an AI turn runs on the page (only the saved text is copied). Deleting the page keeps the document; deleting the document sets `documentCopy` to null. Errors: `404` (not the caller's page), `400 VALIDATION_ERROR` (empty page), `413 PAYLOAD_TOO_LARGE` (over the upload size), `429 QUOTA_EXCEEDED {quota:'storage'}`, `409 CONFLICT {currentState}` only when the page changed and the previous copy is still being indexed (an unchanged page asked again while indexing gets `200` with the existing document as it is), `503 FEATURE_UNAVAILABLE {feature:'documents', reason}`, `429 RATE_LIMITED` (bucket `documents.upload`).
- `GET /api/pages/{id}` gives `PageDto`.
- `PATCH /api/pages/{id} { expectedRevision?, title?, titleSource?:'AI' or 'USER', content?, wordCount?, sources?, force?, resolve?:{id, outcome:'ACCEPTED' or 'REJECTED' or 'STALE'}[] }` gives `PageSaveResult`. Bucket `pages.save`. Save rules below.
- `DELETE /api/pages/{id}?expectedRevision=` gives `204`. It cancels an open turn that holds `page:{id}`. A mismatch is `409 CONFLICT {currentState:'STALE'}`. The chat the page came from stays; deleting a chat keeps its pages.
- `GET /api/pages/limits?providerId=` gives `PageLimits` (`ai` is null when the AI service or the model cannot write pages).
- `POST /api/pages/{id}/writing { brief (1-2000) }` gives `200 PageDto` with `writing` set. `400 GUARD_BLOCKED`, `409 CONFLICT {currentState:'AI_BUSY'}`, 503 as the AI service says. Bucket `pages.create`.
- `PATCH /api/pages/{id}/writing { skip?: string[], rename?: {id, title (1-120)}[], useTemplate?: true, clear?: true }` gives `200 PageDto`. Only EMPTY or FAILED items change, else `409 CONFLICT {currentState: status}`.
- `POST /api/pages/{id}/ai/stop` gives `200 PageDto`. It cancels the open turn of `page:{id}` if there is one.
- `POST /api/pages/{id}/translate { text (1-6000), target:'EN' or 'KM', anchor: RANGE, groupId, part? }` gives `201 PageProposalDto` (kind TRANSLATE, warning `MACHINE_TRANSLATED`). R3 applies. `POST /api/pages/{id}/translate { text (1-6000), target:'EN' or 'KM', preview: true }` gives `200 { text }` (only `text` and `target` are required; `anchor`, `groupId` and `part` are not sent and are ignored if present), stores **nothing** and takes no part in R3 (used to build a translated copy of a whole page). A `text` above 6000 code points is `413 PAYLOAD_TOO_LARGE {maxChars, chars}`. `503 FEATURE_UNAVAILABLE {feature:'translation', reason}` when the translation model is not available (`reason` is `notInstalled` or `notRunning`, as for other features). Bucket `pages.translate`.
- `GET /api/pages/{id}/versions?page=0&size=30` gives `PageResponse<PageVersionSummaryDto>`. `GET /api/pages/{id}/versions/{versionId}` gives `PageVersionDto`.
- `POST /api/pages/{id}/versions { reason?:'MANUAL' or 'AI_WRITE', label? (max 80), title?, content? }` gives `201 PageVersionSummaryDto`. No `content`: a copy of the current page. When that revision is already stored: `200` with that row; if it was an AUTO version its reason is changed to the requested `reason` (MANUAL or AI_WRITE) and its `label` is set. A version that does not fit (no room in the account) is `429 QUOTA_EXCEEDED {quota:'pageStorage', limit}`. With `content`: the caller's copy, reason CONFLICT, page unchanged.
- `POST /api/pages/{id}/versions/{versionId}/restore { expectedRevision }` gives `200 PageDto`. `409 CONFLICT {currentState:'STALE'}` as save rule 1; `409 CONFLICT {currentState:'AI_BUSY'}` while a turn holds the lock. It saves the current text as BEFORE_RESTORE, replaces title and content, adds 1 to the revision, and every PENDING proposal becomes STALE.
- `GET /api/pages/{id}/export?format=md` or `format=docx` (default `md`; any other value is `400 VALIDATION_ERROR`) gives the saved page (pending proposals are never in it) as a file: `Content-Disposition: attachment` with an RFC 5987 UTF-8 name, `X-Content-Type-Options: nosniff`. docx is `503 AI_SERVICE_UNAVAILABLE` when the AI service is down. Bucket `pages.export`.
- `GET /api/documents/{id}/page-source` gives `PageSourceTextDto`. It creates nothing and never writes to the document. PDF `415`; not READY `409 CONFLICT {currentState: status}`; text over the page limit `413 {maxBytes, bytes}`; unreadable or not UTF-8 `415`; docx with the AI service down `503`; docx with Documents switched off `503 FEATURE_UNAVAILABLE`.

**Export (the only path).** Markdown and Word are both built by the backend; the browser builds Markdown only as a fallback when a save fails.
- Markdown: `# {title}`, a blank line, then the content. The title line is skipped when the content already starts with a level-1 heading.
- Sources: a `## Sources` list is appended **only when** the page has `sources`, the text still has `[n]` markers, **and the content has no `## Sources` heading yet** (a page opened from a chat answer may already carry one). One numbered link per number that is still in the text. Word gets the same title and the same Sources.
- File name: the title, NFC, without slash, backslash, colon, star, question mark, double quote, angle brackets, pipe, control characters and zero-width spaces; no leading dot; cut to 80 characters without cutting a Khmer cluster (never right after the coeng sign U+17D2); else `Untitled page`; then `.md` or `.docx`.

**Save rules** (`PATCH /api/pages/{id}`, one transaction, page row locked)

1. `title` or `content` present: `expectedRevision` is required (else 400). `revision != expectedRevision` and `force` not true: `409 CONFLICT {currentState:'STALE', currentRevision, updatedAt}`.
2. `force: true`: skip rule 1 and first save the current title and content as a version with reason CONFLICT.
3. `resolve`: each id must be a proposal of this page, else `404 NOT_FOUND {resource:'proposal'}`. Already in that outcome: ignored. PENDING may go to any outcome; STALE only to REJECTED; anything else `409 CONFLICT {currentState:'RESOLVED'}`. ACCEPTED needs `content` in the same request (else 400). When an ACCEPTED proposal has `autoAccept = false`, first save the current content as a version with reason BEFORE_AI: **one BEFORE_AI version per (page, group)**, stored with `group_id` (accepting the parts of one group, in one request or in several, writes one such version, not one per proposal). A resolve-only request needs no `expectedRevision`.
4. Title: trimmed, 1 to 200 characters, blank is 400. `titleSource` is USER unless given.
5. Content: a NUL character is 400. Over the page limit: `413 {maxBytes, bytes}`. The size checks (page limit and account quota) refuse only a save that makes the page bigger; a smaller save is always allowed. Account over quota: delete this page's oldest AUTO versions first; still over: `429 QUOTA_EXCEEDED {quota:'pageStorage', limit}` (`limit` in bytes).
6. AUTO version: when the content changes and the newest version (or the page creation) is at least 10 minutes old, save the old content with reason AUTO before writing. A CONFLICT, BEFORE_AI or BEFORE_RESTORE version that does not fit is treated the same way: first delete this page's oldest AUTO versions; if it still does not fit, skip it and answer `historyFull: true`. (An explicit `POST /versions` with no room is `429 pageStorage`, not skipped.) A save never fails because of a version.
7. `revision` goes up by 1 only when the title or content really changed. An identical save answers the current revision.
8. At most 30 versions per page: delete the oldest AUTO, then the oldest non-MANUAL, then the oldest. No version is written when the newest one already has the current revision, except BEFORE_AI, which is exempt from this check.

**Turn tasks** (`POST /api/harness/turns`, target `{ type:'PAGE', id }`, lock `page:{id}`)

- `PAGE_OUTLINE`: `taskInput` `{}`. Needs `writing` with `plan.single = false` and no READY item, else `409 CONFLICT {currentState:'NO_PLAN'}`. `done.data` is `{ pageId, writing }`.
- `PAGE_SECTION`: `taskInput` is `{ sectionId, before (0-2000), groupId }` or `{ section:{ title? (1-120), about (1-500) }, anchor: CURSOR or END, before, groupId, messageId? }`. When only `about` is sent, the heading is made by code from `about`. `done.data` is `{ pageId, proposal, unchanged:false, writing }`.
- `PAGE_EDIT`: `{ op, tone?, instruction? (1-500, required for CUSTOM), text (1-6000 Markdown), before (0-400), after (0-300), sectionHeading?, anchor: RANGE, part?:{index,total}, groupId, messageId? }`. `done.data` is `{ pageId, proposal or null, unchanged }`.
- `PAGE_CONTINUE`: `{ before (1-2000), nextHeading?, sectionHeading?, anchor: CURSOR or END, groupId, messageId? }`. `done.data` is `{ pageId, proposal, unchanged:false }`.
- Where a section with `sectionId` goes: the browser inserts it by outline order, before the heading of the first later READY outline item that is found in the document (rule R5), else at the end; `before` is the text ahead of that point. The same rule is used when a pending auto-accept proposal is inserted as the page opens.
- Before the stream starts: 404; a page within 16 KB of its size limit `413 {maxBytes, bytes}`; R3 `409 CONFLICT {currentState:'REVIEW'}`; R2 lock `409 CONFLICT`; a `sectionId` whose item is not EMPTY or FAILED `409 CONFLICT {currentState: status}`.
- apply (page row locked): when the page is gone, or a PENDING proposal of another group exists, the result is discarded (turn CANCELLED). `PAGE_OUTLINE` sets `writing.title` and `writing.items` (ids `s1`, `s2`, ..., all EMPTY). The others insert one proposal unless `unchanged`. `autoAccept` is true only for `PAGE_SECTION` with `sectionId`; that outline item becomes READY and takes the fragment's `gist`. apply never reads or writes `revision`, `title` or `content`.
- A `PAGE_SECTION` turn with `sectionId` that ends FAILED **or BLOCKED** sets the item FAILED. CANCELLED and EXPIRED leave it EMPTY.
- `token` events carry the draft for every page task (the client ignores them for `PAGE_OUTLINE`). `retry` clears the draft. Stop saves nothing: text that did not pass the server checks never enters a page.
- Retention: the text kept in the turn row of a page turn (the `text` and `anchor.quote` of the request) is cleared 7 days after the turn ends and when the page is deleted.
- Internal `taskInput` to the AI service = the public fields plus `page: { id, title, markdown (first 60,000 characters), truncated, request, plan, items }`. AI finalize `data`: `PAGE_OUTLINE` `{ title, sections: OutlineSection[] }`; the others a `PageFragment`.
- A COMPLETED page turn (`PAGE_OUTLINE`, `PAGE_SECTION`, `PAGE_EDIT`, `PAGE_CONTINUE`) may carry `TurnResult.notice` (for example a safety note added by the guard). It is not stored; the browser shows it once. Internally, the AI service's finalize response for a page task has a top-level `notice: string | null`, already in the output language, and the backend copies it to `TurnResult.notice`.
- Page turns use the bucket of `POST /api/harness/turns` (§3.3). Turn outcomes for page tasks are in the table of §6.4.

**Chat link** (MESSAGE turns, CHAT tab)

- `HarnessTurnRequest.page` is `{ mode, pageId?, hasSelection?, cursorSection?, section? }`. Absent means `AUTO`. `EDIT` needs the caller's `pageId`.
- `page.section` (EDIT only; sent by the "which part?" chips with the original instruction resent): the section the person picked, in the AI's numbering: `0` = the text before the first `## ` heading, the first `## ` heading = `1` (headings inside code fences do not count). An integer from 0 to the page's section count, else `400 VALIDATION_ERROR` (`page.section`). Passed to prepare as `pages.open.section` (null when absent).
- Which requests open a page (mode `AUTO`): an essay, report, assignment, study notes, article, CV or cover letter. An email, a message or a short letter stays in chat. Every chat answer also has "Open as a page". Mode `NEVER` never opens one. In a Documents chat (`chat.tab = DOCS`) a page is never opened. When the topic of the request is only a pronoun ("write a report about it"), the topic of the earlier question is used if there is one, else no page is opened.
- The backend adds to the prepare request: `pages: { mode, canCreate, open: { id, title, markdown, truncated, hasSelection, cursorSection, section } or null }`. **A prepare request without `pages` means mode `NEVER`**, so the AI service can be updated before the backend.
- The AI prepare stream may end with the internal event `page`: `{ action:'CREATE'|'INSTRUCT'|'ASK_TARGET', plan?, request?, instruction?, content, originalContent, translations, suggestions, context, guardEvents }`. The public stream still ends with a normal `done`.
- Backend on `page`: CREATE makes a page (origin CHAT, `chatId`, title = `plan.topic` or `Untitled`, `titleSource` DEFAULT, `writing = { request, plan, title:null, items, startedAt }`; a single plan gets one item `s1`) and saves the assistant message (COMPLETE, the fixed text) with `meta.page`, **in one transaction**: when the turn was cancelled in between, no page is left behind. INSTRUCT adds a new `groupId`.
- A normal answer in EDIT mode gets `meta.page = { pageId, action:'NOT_CHANGED' }`. A document request that could not open a page because the account is full gets `{ pageId:null, action:'LIMIT_REACHED' }`. A question about the page's content in EDIT mode is answered with a fixed reply from the rules files (no model call): "Lumen can't read the page to answer questions yet." (English and Khmer). The page is not changed and `meta.page` is `NOT_CHANGED`.

**AI service, internal** (header `X-Internal-Token`; details in `AI_SERVICE.md`)

- `POST /pages/plan { user, disabledRules, provider, request }` gives `{ guard:{ action:'ALLOW'|'BLOCK'|'SUPPORT', categories, refusal }, plan: PagePlan or null }`.
- `POST /pages/limits { provider }` gives `{ available, maxSections, sectionWords, partChars:{EN,KM}, maxParts, beforeChars, khmerEdits }`.
- `POST /pages/docx-import { path }` (inside `STORAGE_DIR`, ends in `.docx`) gives `{ markdown, lost }`; errors `DOCX_UNREADABLE` (the backend answers 415) and `DOCX_TOO_LARGE` (413).
- `POST /pages/docx-export { title, markdown, sources }` gives the file bytes.
- `POST /translate` (exists) also translates table rows cell by cell.
- The backend calls these (and `translate`) outside any database transaction, then locks the page and checks R3 again before it writes.

**Limits.** 256 KB per page, 200 pages per account, 30 versions per page, 50 MB of page text per account (pages plus versions), 12 pending proposals. Buckets are in §3.3. Demo build: 100 KB per page, 20 pages, 5 versions.

**Resolved rules** (settled by R1 to R6 and this section)

- Lock scope: one AI job per page, lock `page:{id}` (R2). A save is never blocked by a running AI job.
- One pending group per page (R3), whole accept or reject.
- A second browser tab on the same page is read-only in the browser; the `409 STALE` dialog is the fallback for another device.
- Markdown and Word export are built by the backend only (the export rules above).
- The demo build keeps 5 versions per page.
- The rule switches are `quality.page_open` ("Write documents as pages") and `quality.page_checks` (§4.12).
- Web research and citations for pages are not part of this version: page tasks make no web call, and an AI-written page is shown as not checked against sources.

---

## 7. Example: one complete MESSAGE turn (CLIENT generation)

```
POST /api/harness/turns
{ "task":"MESSAGE", "providerId":"…", "chatId":"…", "content":"How much is the library late fee?", "outputLanguage":"EN" }

event: turn
data: {"turnId":"t1","task":"MESSAGE","generation":"CLIENT","userMessage":{…},"expiresAt":"…"}

event: status
data: {"stage":"CHECKING_INPUT"}

event: status
data: {"stage":"RETRIEVING"}

event: sources
data: [{"n":1,"kind":"DOC","title":"handbook.pdf","documentId":"…","chunkId":"…","page":1,"snippet":"Students may borrow up to 3 books…","score":0.71}]

event: prepared
data: {"turnId":"t1","messages":[{"role":"system","content":"You are …"},{"role":"user","content":"REFERENCE DATA …"}],"params":{"temperature":0.2,…},"outputSchema":null,"modelProfile":{…},"clientGuard":{…},"attempt":1}
```
Browser generates with the visitor's model, then:
```
POST /api/harness/turns/t1/complete
{ "content":"The late fee is 500 riel per book for each day after the due date [1].", "finishReason":"STOP",
  "stats":{"model":"qwen2.5:1.5b","ttftMs":620,"tokensPerSec":31.2,"outputTokens":24,"totalMs":1400}, "attempt":1 }

200 { "turnId":"t1","task":"MESSAGE","status":"COMPLETED","message":{ …"meta":{"grounding":{"level":"GROUNDED",…}}… },"data":null,"notice":null }
```
