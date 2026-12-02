import type {
  AspectRatio,
  AuthResponse,
  ChatDto,
  ChatSearchHitDto,
  EvalCategory,
  EvalResultDto,
  HarnessTurnRequest,
  ImageDto,
  InterviewItem,
  JobDto,
  LearningPathDto,
  LearningStepDto,
  MessageDto,
  MessageMeta,
  ModelProfile,
  OutputLanguage,
  PlanDto,
  ProjectDto,
  ProviderDto,
  SettingsDto,
  SentenceReport,
  SourceDto,
  TurnDto,
  TurnResult,
  ToolResultDto,
  UserDto,
  MetricsSummaryDto,
  ModelUsageDto,
} from "@/types/api";
import * as C from "./content";
import { db, now, save, uid, type DemoDocument, type DemoEvalRun, type UserData } from "./db";
import { extractText } from "./extract";
import * as Pages from "./pages";
import { rulesDto, rulesOffMeta, setDisabled } from "./rules";
import { DEMO_ACCOUNT, DEMO_COOKIE } from "./mode";
import { DemoHttpError, errorResponse, fail, json, sleep, sse, type Emit } from "./http";

/**
 * The demo backend. `demoFetch` takes the same (path, init) as `fetch` and answers like the Spring backend
 * (API_CONTRACT.md): same paths, status codes, error bodies and SSE events, with sample content from ./content.ts.
 * Only loaded when NEXT_PUBLIC_LUMEN_DEMO=1 (see lib/api.ts).
 */

type Ctx = {
  m: RegExpMatchArray;
  q: URLSearchParams;
  body: Record<string, unknown>;
  form: FormData | null;
  signal?: AbortSignal;
  path: string;
};
type Handler = (c: Ctx, u: UserData, me: UserDto) => Promise<Response> | Response;
type PublicHandler = (c: Ctx) => Promise<Response> | Response;

const routes: { method: string; re: RegExp; auth: boolean; h: Handler | PublicHandler }[] = [];
const on = (method: string, pattern: string, h: Handler) =>
  routes.push({ method, re: new RegExp(`^${pattern.replace(/\{id\}/g, "([^/]+)")}$`), auth: true, h });
const pub = (method: string, pattern: string, h: PublicHandler) =>
  routes.push({ method, re: new RegExp(`^${pattern}$`), auth: false, h });

// ---- helpers -----------------------------------------------------------------------------------------------------

const later = (ms: number) => new Date(Date.now() + ms).toISOString();

function setHint(on: boolean) {
  const secure = location.protocol === "https:" ? "; secure" : "";
  document.cookie = on
    ? `${DEMO_COOKIE}=1; path=/; max-age=${14 * 86400}; samesite=lax${secure}`
    : `${DEMO_COOKIE}=; path=/; max-age=0; samesite=lax${secure}`;
}

const notFound = (resource: string) => fail(404, "NOT_FOUND", "Not found.", { resource });
const invalid = (fields: Record<string, string>) => fail(400, "VALIDATION_ERROR", "The request is not valid.", { fields });

function find<T extends { id: string }>(list: T[], id: string, resource: string): T {
  return list.find((x) => x.id === id) ?? notFound(resource);
}

function page<T>(items: T[], q: URLSearchParams) {
  const size = Math.min(100, Math.max(1, Number(q.get("size") ?? 20) || 20));
  const p = Math.max(0, Number(q.get("page") ?? 0) || 0);
  return {
    items: items.slice(p * size, p * size + size),
    page: p,
    size,
    totalItems: items.length,
    totalPages: Math.max(1, Math.ceil(items.length / size)),
  };
}

const byUpdated = <T extends { updatedAt: string }>(a: T, b: T) => b.updatedAt.localeCompare(a.updatedAt);
const byCreated = <T extends { createdAt: string }>(a: T, b: T) => b.createdAt.localeCompare(a.createdAt);
const str = (v: unknown) => (typeof v === "string" ? v : "");

function defaultSettings(): SettingsDto {
  let tz = "Asia/Phnom_Penh";
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || tz;
  } catch {
    // keep default
  }
  return {
    theme: "SYSTEM", uiLanguage: "EN", outputLanguage: "EN", answerLength: "NORMAL", temperature: null,
    askBeforeSearch: false, guardProfile: "STANDARD", timezone: tz, showSpeedStats: true, defaultProviderId: null,
    aboutMe: null, howToAnswer: null,
  };
}

const PROFILE: ModelProfile = {
  family: "demo", contextWindow: 8192, systemRole: true, jsonSchema: true, thinking: "NONE", disableThinking: "NONE",
  khmerNative: false, maxOutputTokens: 1024, topP: 0.9, repeatPenalty: 1.1, tokenFactor: 1,
};

function provider(name: string, kind: ProviderDto["kind"], model: string, isDefault: boolean, baseUrl: string | null = null): ProviderDto {
  return {
    id: uid(), name, kind,
    generation: "SERVER", // every demo model is "run" by the demo server (no download, no local Ollama)
    baseUrl, model, hasApiKey: false, isDefault, status: kind === "HOST" ? "OK" : "UNTESTED",
    lastTestedAt: kind === "HOST" ? now() : null, lastTestMessage: null, modelProfile: PROFILE,
    features: { chat: true, documents: true, webSearch: true, learning: true, images: kind === "HOST" },
    createdAt: now(),
    available: true, // the demo never uninstalls a model
  };
}

function settingsOf(u: UserData): SettingsDto {
  return {
    ...u.settings, defaultProviderId: u.providers.find((p) => p.isDefault)?.id ?? null,
    // Demo data saved before custom instructions existed has no such fields.
    aboutMe: u.settings.aboutMe ?? null, howToAnswer: u.settings.howToAnswer ?? null,
  };
}

const chatDto = (_u: UserData, c: ChatDto): ChatDto => ({ ...c });

function projectDto(u: UserData, p: ProjectDto): ProjectDto {
  return { ...p, chatCount: u.chats.filter((c) => c.projectId === p.id).length };
}

function meta(task: MessageDto["meta"]["task"], extra: Partial<MessageMeta> = {}): MessageMeta {
  return {
    task, pipeline: null, providerKind: null, model: null, outputLanguage: "EN", inputLanguage: null, sources: [],
    grounding: null, guard: null, tools: [], suggestions: [], stats: null, finishReason: null, feedback: null, ...extra,
  };
}

function message(chatId: string, parentId: string | null, role: MessageDto["role"], content: string, m: MessageMeta, status: MessageDto["status"] = "COMPLETE"): MessageDto {
  return { id: uid(), chatId, parentId, role, content, originalContent: null, translations: {}, status, meta: m, createdAt: now() };
}

function publicDoc(d: DemoDocument) {
  return {
    id: d.id, filename: d.filename, mime: d.mime, sizeBytes: d.sizeBytes, pages: d.pages, status: d.status, error: d.error,
    chunkCount: d.chunkCount, language: d.language, createdAt: d.createdAt,
  };
}

// ---- seed data for a new demo account ------------------------------------------------------------------------------

const GUIDE = `# Lumen demo guide

Lumen is a learning assistant whose AI runs on your own computer. This demo shows every screen with sample answers.

## Chat
Ask any study question. Turn on web search to get an answer with numbered sources from the web. Answers can be shown in English, Khmer or both.

## Documents
Upload a PDF, Word, TXT or Markdown file and ask questions about it. Every answer cites the passage it used, and clicking a citation opens that place in the file.

## Image
Describe a picture. Lumen asks a few questions, writes a better prompt for you to approve, then generates images. You can make variations or remove the background.

## Learning paths
Tell Lumen what you want to learn. It interviews you, proposes a step-by-step plan, writes short lessons and quizzes you after each one.

## Privacy
In the real app everything runs locally: your files, chats and models never leave your computer.`;

function seed(): UserData {
  const host = provider("Demo model", "HOST", "lumen-demo", true);
  const u: UserData = {
    settings: defaultSettings(), chats: [], messages: [], projects: [], providers: [host], documents: [], jobs: [],
    imageSessions: [], images: [], paths: [], quizzes: [], evalRuns: [], turns: [],
  };
  seedImages(u);
  const chunks = C.chunkPages([GUIDE]).map((c) => ({ id: uid(), ...c }));
  u.documents.push({
    id: uid(), filename: "Lumen-demo-guide.md", mime: "text/markdown", sizeBytes: GUIDE.length, pages: null, status: "READY",
    error: null, chunkCount: chunks.length, language: "EN", createdAt: now(), pageTexts: [GUIDE], chunks, fingerprint: "seed-guide",
  });
  return u;
}

// ---- auth --------------------------------------------------------------------------------------------------------

function authResponse(user: UserDto, u: UserData): AuthResponse {
  return { user, settings: settingsOf(u), accessToken: "demo", accessTokenExpiresAt: later(30 * 60_000) };
}

pub("POST", "/api/auth/register", ({ body }) => {
  const name = str(body.name).trim();
  const email = str(body.email).trim().toLowerCase();
  const password = str(body.password);
  const fields: Record<string, string> = {};
  if (name.length < 1 || name.length > 60) fields.name = "1–60 characters";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) fields.email = "Enter a valid email";
  if (password.length < 8 || password.length > 72 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) fields.password = "8–72 characters with a letter and a digit";
  if (Object.keys(fields).length) invalid(fields);
  if (db.accountByEmail(email)) fail(409, "EMAIL_TAKEN", "An account with this email already exists.");
  const user: UserDto = { id: uid(), name, email, role: "USER", createdAt: now() };
  const data = seed();
  db.addAccount({ user, password }, data);
  db.setSession(user.id);
  setHint(true);
  return json(authResponse(user, data), 201);
});

pub("POST", "/api/auth/login", ({ body }) => {
  const email = str(body.email).trim().toLowerCase();
  if (email === DEMO_ACCOUNT.email && !db.accountByEmail(email)) {
    const user: UserDto = { id: uid(), name: DEMO_ACCOUNT.name, email, role: "USER", createdAt: now() };
    db.addAccount({ user, password: DEMO_ACCOUNT.password }, seed());
  }
  const a = db.accountByEmail(email);
  if (!a || a.password !== str(body.password)) fail(401, "INVALID_CREDENTIALS", "Wrong email or password.");
  db.setSession(a!.user.id);
  setHint(true);
  return json(authResponse(a!.user, db.data(a!.user.id)));
});

pub("POST", "/api/auth/refresh", () => {
  const a = db.me();
  if (!a) {
    setHint(false);
    fail(401, "REFRESH_INVALID", "Your session ended. Please log in again.");
  }
  return json(authResponse(a!.user, db.data(a!.user.id)));
});

pub("POST", "/api/auth/logout", () => {
  db.setSession(null);
  setHint(false);
  return json(null, 204);
});

on("GET", "/api/auth/me", (_c, u, me) => json({ user: me, settings: settingsOf(u) }));

on("DELETE", "/api/users/me", ({ body }, _u, me) => {
  const a = db.me();
  if (!a || a.password !== str(body.password)) fail(401, "INVALID_CREDENTIALS", "Wrong password.");
  Pages.clearDemoPages(me.id);
  db.removeAccount(me.id);
  setHint(false);
  return json(null, 204);
});

// Ticket 11 "Your data": usage numbers and the export. The demo export is one JSON file (the real one is a zip).
const DEMO_STORAGE_LIMIT = 550 * 1024 * 1024;
const demoExports = new Map<string, number>();
async function demoPageList(u: UserData, me: UserDto) {
  const r = (await Pages.listPages(u, me, new URLSearchParams("size=100")).json()) as { items: unknown[]; totalItems: number };
  return r;
}
on("GET", "/api/users/me/usage", async (_c, u, me) =>
  json({
    storageBytes: u.documents.reduce((n, d) => n + (d.sizeBytes || 0), 0),
    storageLimitBytes: DEMO_STORAGE_LIMIT,
    chats: u.chats.length,
    documents: u.documents.length,
    images: u.images.length,
    pages: (await demoPageList(u, me)).totalItems,
    learningPaths: u.paths.length,
  }),
);
on("GET", "/api/users/me/export", async (_c, u, me) => {
  const last = demoExports.get(me.id) ?? 0;
  const wait = Math.ceil((last + 3_600_000 - Date.now()) / 1000);
  if (wait > 0) fail(429, "RATE_LIMITED", "You can download your data once an hour.", { retryAfterSeconds: wait });
  demoExports.set(me.id, Date.now());
  const day = now().slice(0, 10);
  const body = {
    exportedAt: now(),
    user: { id: me.id, name: me.name, email: me.email },
    settings: settingsOf(u),
    chats: u.chats.map((c) => ({ ...c, messages: u.messages.filter((m) => m.chatId === c.id) })),
    projects: u.projects,
    documents: u.documents.map(publicDoc),
    images: u.images,
    learningPaths: u.paths,
    quizzes: u.quizzes,
    modelTestRuns: u.evalRuns,
    pages: (await demoPageList(u, me)).items,
  };
  return new Response(JSON.stringify(body, null, 2), {
    status: 200,
    headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="lumen-export-${day}.json"` },
  });
});

// ---- settings ----------------------------------------------------------------------------------------------------

on("GET", "/api/settings", (_c, u) => json(settingsOf(u)));
on("PATCH", "/api/settings", ({ body }, u) => {
  const { defaultProviderId, aboutMe, howToAnswer, ...rest } = body as Partial<SettingsDto>;
  // Custom instructions (API_CONTRACT): absent or null = unchanged; trimmed; blank clears; > 1500 code points or NUL → 400.
  const instructions: Partial<SettingsDto> = {};
  for (const [key, v] of [["aboutMe", aboutMe], ["howToAnswer", howToAnswer]] as const) {
    if (v == null) continue;
    if (typeof v !== "string" || [...v].length > 1500 || v.includes("\0")) invalid({ [key]: "At most 1500 characters" });
    const t = v.trim();
    instructions[key] = t ? t : null;
  }
  u.settings = { ...u.settings, ...instructions };
  if (defaultProviderId) {
    find(u.providers, defaultProviderId, "provider");
    u.providers.forEach((p) => (p.isDefault = p.id === defaultProviderId));
  }
  u.settings = { ...u.settings, ...rest };
  save();
  return json(settingsOf(u));
});

// Rules panel (sample catalogue in ./rules.ts).
on("GET", "/api/rules", (_c, u) => json(rulesDto(u)));
on("PATCH", "/api/rules", ({ body }, u) => (setDisabled(u, body), save(), json(rulesDto(u))));

// ---- chats, projects, messages -------------------------------------------------------------------------------------

on("GET", "/api/chats", ({ q }, u) => {
  const tab = q.get("tab") ?? "CHAT";
  const term = (q.get("q") ?? "").trim().toLowerCase();
  const projectId = q.get("projectId");
  const items = u.chats
    .filter((c) => c.tab === tab && (!term || c.title.toLowerCase().includes(term)) && (!projectId || c.projectId === projectId))
    .sort(byUpdated)
    .map((c) => chatDto(u, c));
  return json(page(items, q));
});

// GET /api/chats/search (API_CONTRACT): title or message text contains q (plain substring, case-insensitive); the
// chat's newest matching message with ~60 characters each side; sorted by updatedAt. Registered before /api/chats/{id}.
on("GET", "/api/chats/search", ({ q }, u) => {
  const term = (q.get("q") ?? "").trim();
  if (term.length < 1 || term.length > 200) invalid({ q: "1 to 200 characters" });
  const tab = q.get("tab");
  const low = term.toLowerCase();
  const hits: ChatSearchHitDto[] = [];
  for (const chat of [...u.chats].filter((c) => !tab || c.tab === tab).sort(byUpdated)) {
    const titleMatch = chat.title.toLowerCase().includes(low);
    const msg = u.messages
      .filter((m) => m.chatId === chat.id && m.content.toLowerCase().includes(low))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (!titleMatch && !msg) continue;
    let snippet: string | null = null;
    let matchStart: number | null = null;
    if (msg) {
      const text = msg.content.replace(/\s+/g, " ").trim();
      const at = text.toLowerCase().indexOf(low);
      const start = Math.max(0, at - 60);
      const end = Math.min(text.length, at + term.length + 60);
      const head = start > 0 ? "…" : "";
      snippet = `${head}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
      matchStart = at < 0 ? null : head.length + at - start;
    }
    hits.push({
      chat: chatDto(u, chat), titleMatch, messageId: msg?.id ?? null, snippet,
      matchStart, matchLength: matchStart == null ? null : term.length,
    });
  }
  return json(page(hits, q));
});

on("POST", "/api/chats", ({ body }, u) => {
  const title = str(body.title).trim().slice(0, 80);
  const ids = Array.isArray(body.documentIds) ? (body.documentIds as string[]) : [];
  const c: ChatDto = {
    id: uid(), tab: body.tab === "DOCS" ? "DOCS" : "CHAT", title: title || "New chat", titleSource: title ? "USER" : "DEFAULT",
    documentIds: ids.filter((id) => u.documents.some((d) => d.id === id && d.status === "READY")),
    activeLeafId: null, lastMessagePreview: null, pinned: false, projectId: null, createdAt: now(), updatedAt: now(),
  };
  u.chats.push(c);
  save();
  return json(c, 201);
});

on("GET", "/api/chats/{id}", ({ m }, u) => json(chatDto(u, find(u.chats, m[1], "chat"))));

on("PATCH", "/api/chats/{id}", ({ m, body }, u) => {
  const c = find(u.chats, m[1], "chat");
  if (typeof body.title === "string" && body.title.trim()) {
    c.title = body.title.trim().slice(0, 120);
    c.titleSource = "USER";
  }
  if (Array.isArray(body.documentIds)) c.documentIds = (body.documentIds as string[]).filter((id) => u.documents.some((d) => d.id === id));
  if (typeof body.activeLeafId === "string") {
    find(u.messages.filter((x) => x.chatId === c.id), body.activeLeafId, "message");
    c.activeLeafId = body.activeLeafId;
  }
  if (typeof body.pinned === "boolean") c.pinned = body.pinned;
  if (typeof body.projectId === "string") c.projectId = find(u.projects, body.projectId, "project").id;
  if (body.removeFromProject === true) c.projectId = null;
  save();
  return json(chatDto(u, c));
});

on("DELETE", "/api/chats/{id}", ({ m }, u) => {
  find(u.chats, m[1], "chat");
  u.chats = u.chats.filter((c) => c.id !== m[1]);
  u.messages = u.messages.filter((x) => x.chatId !== m[1]);
  save();
  return json(null, 204);
});

on("GET", "/api/chats/{id}/messages", ({ m }, u) => {
  const c = find(u.chats, m[1], "chat");
  const messages = u.messages.filter((x) => x.chatId === c.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return json({ chatId: c.id, activeLeafId: c.activeLeafId, messages });
});

// ---- pages (stage 1; ./pages.ts keeps them in their own storage key) ----
on("GET", "/api/pages/limits", () => Pages.pageLimits());
on("GET", "/api/pages", ({ q }, u, me) => Pages.listPages(u, me, q));
on("POST", "/api/pages", ({ body }, u, me) => Pages.createPage(u, me, body));
on("GET", "/api/pages/{id}", ({ m }, u, me) => Pages.getPage(u, me, m[1]));
on("PATCH", "/api/pages/{id}", ({ m, body }, u, me) => Pages.savePage(u, me, m[1], body));
on("DELETE", "/api/pages/{id}", ({ m, q }, u, me) => Pages.deletePage(u, me, m[1], q));
on("GET", "/api/pages/{id}/versions", ({ m }, u, me) => Pages.listVersions(u, me, m[1]));
on("POST", "/api/pages/{id}/versions", ({ m, body }, u, me) => Pages.createVersion(u, me, m[1], body));
on("GET", "/api/pages/{id}/versions/{id}", ({ m }, u, me) => Pages.getVersion(u, me, m[1], m[2]));
on("POST", "/api/pages/{id}/versions/{id}/restore", ({ m, body }, u, me) => Pages.restoreVersion(u, me, m[1], m[2], body));
on("GET", "/api/pages/{id}/export", ({ m, q }, u, me) => Pages.exportPage(u, me, m[1], q));
// Owner request: a page's Markdown copy in Documents, ingested like an upload (one copy per page, replaced in place).
on("POST", "/api/pages/{id}/document", ({ m }, u, me) => {
  const src = Pages.pageForCopy(me, m[1]);
  const text = src.content;
  const pages = [text];
  const chunks = C.chunkPages(pages).map((c) => ({ id: uid(), ...c }));
  const name = `${src.title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").trim().slice(0, 120) || "Untitled"}.md`;
  const old = src.copyOf ? u.documents.find((d) => d.id === src.copyOf) : undefined;
  const d: DemoDocument = {
    id: old?.id ?? uid(), filename: name, mime: "text/markdown", sizeBytes: new TextEncoder().encode(text).length,
    pages: null, status: "PARSING", error: null, chunkCount: 0, language: C.isKhmer(text) ? "KM" : "EN",
    createdAt: old?.createdAt ?? now(), pageTexts: pages, chunks, fingerprint: `page:${m[1]}:${now()}`, pendingError: null,
  };
  u.documents = [...u.documents.filter((x) => x.id !== d.id), d];
  const job = newJob(u, "INGEST");
  job.result = { documentId: d.id };
  Pages.setDocumentCopy(me, m[1], d.id);
  save();
  runJob(u, job, ["PARSING", "CHUNKING", "EMBEDDING"], 2600, () => finishIngest(d, job));
  return json(publicDoc(d), old ? 200 : 201);
});
on("POST", "/api/pages/{id}/translate", ({ m, body }, _u, me) => Pages.translatePage(me, m[1], body));
// stage 2: writing with Lumen (the PAGE_OUTLINE / PAGE_SECTION turns are in pageTurn below)
on("POST", "/api/pages/{id}/writing", ({ m, body }, u, me) => Pages.startWriting(u, me, m[1], body));
on("PATCH", "/api/pages/{id}/writing", ({ m, body }, u, me) => Pages.patchWriting(u, me, m[1], body));
on("POST", "/api/pages/{id}/ai/stop", ({ m }, u, me) => {
  for (const [turnId, pageId] of pageTurns) if (pageId === m[1]) { const f = flags.get(turnId); if (f) f.cancel = true; }
  return Pages.stopWriting(u, me, m[1]);
});

on("GET", "/api/projects", (_c, u) => json([...u.projects].sort(byCreated).map((p) => projectDto(u, p))));
on("POST", "/api/projects", ({ body }, u) => {
  const name = str(body.name).trim();
  if (!name || name.length > 60) invalid({ name: "1–60 characters" });
  if (u.projects.length >= 100) fail(429, "QUOTA_EXCEEDED", "You have reached the limit of 100 projects.", { quota: "projects", limit: 100 });
  const p: ProjectDto = { id: uid(), name, chatCount: 0, createdAt: now(), updatedAt: now() };
  u.projects.push(p);
  save();
  return json(p, 201);
});
on("PATCH", "/api/projects/{id}", ({ m, body }, u) => {
  const p = find(u.projects, m[1], "project");
  const name = str(body.name).trim();
  if (!name || name.length > 60) invalid({ name: "1–60 characters" });
  p.name = name;
  p.updatedAt = now();
  save();
  return json(projectDto(u, p));
});
on("DELETE", "/api/projects/{id}", ({ m }, u) => {
  find(u.projects, m[1], "project");
  u.projects = u.projects.filter((p) => p.id !== m[1]);
  u.chats.forEach((c) => c.projectId === m[1] && (c.projectId = null));
  save();
  return json(null, 204);
});

on("POST", "/api/messages/{id}/translate", ({ m, body }, u) => {
  const msg = find(u.messages, m[1], "message");
  const target = body.target === "KM" ? "KM" : "EN";
  let text = msg.translations[target];
  if (!text) {
    const t = C.topicFor(msg.originalContent ?? msg.content);
    text = target === "KM" ? (t?.km ?? `**ការបកប្រែគំរូ (Demo)៖** នៅក្នុងកម្មវិធីពិត ចម្លើយនេះត្រូវបានបកប្រែជាភាសាខ្មែរដោយម៉ូដែលនៅលើកុំព្យូទ័ររបស់អ្នក។\n\n${msg.content}`) : (msg.originalContent ?? msg.content);
    msg.translations[target] = text;
    save();
  }
  return json({ messageId: msg.id, target, text });
});

on("POST", "/api/messages/{id}/feedback", ({ m, body }, u) => {
  const msg = find(u.messages, m[1], "message");
  if (msg.role !== "ASSISTANT") invalid({ messageId: "Only answers can be rated" });
  if (body.rating !== 1 && body.rating !== -1) invalid({ rating: "1 or -1" });
  msg.meta.feedback = { rating: body.rating === -1 ? -1 : 1, reason: typeof body.reason === "string" ? body.reason.slice(0, 500) : null };
  save();
  return json(null, 204);
});

// ---- providers -----------------------------------------------------------------------------------------------------

/**
 * Like the real backend, every chat model "installed in the host's Ollama" shows up by itself as its own HOST row:
 * the demo has two (lumen-demo and lumen-demo-large). Older demo data gets the second one on its next list read.
 */
const DEMO_HOST_MODELS = [
  { name: "Demo model", model: "lumen-demo" },
  { name: "Demo model (large)", model: "lumen-demo-large" },
];
function discoverHostModels(u: UserData) {
  let added = false;
  for (const m of DEMO_HOST_MODELS) {
    if (u.providers.some((p) => p.kind === "HOST" && p.model === m.model)) continue;
    u.providers.push(provider(m.name, "HOST", m.model, !u.providers.some((p) => p.isDefault)));
    added = true;
  }
  if (added) save();
}
on("GET", "/api/providers", (_c, u) => {
  discoverHostModels(u);
  return json(u.providers);
});
on("GET", "/api/providers/catalog", () =>
  json({
    host: { available: true, models: DEMO_HOST_MODELS.map((m) => m.model) },
    browser: {
      models: [
        { id: "Qwen3.5-2B-q4f16_1-MLC", fallbackId: "Qwen3.5-2B-q4f32_1-MLC", label: "Qwen 3.5 · 2B (recommended)", vramMb: 1900, fallbackVramMb: 2600, recommended: true },
        { id: "Llama-3.2-1B-Instruct-q4f16_1-MLC", fallbackId: "Llama-3.2-1B-Instruct-q4f32_1-MLC", label: "Llama 3.2 · 1B (small)", vramMb: 880, fallbackVramMb: 1130, recommended: false },
      ],
    },
    ollamaSuggestions: [
      { tag: "llama3.2", label: "Llama 3.2 · 3B", sizeGb: 2.0, note: "Fast, good English" },
      { tag: "gemma3:4b", label: "Gemma 3 · 4B", sizeGb: 3.3, note: "Better Khmer" },
    ],
  }),
);
on("POST", "/api/providers", ({ body }, u) => {
  const kind = body.kind === "BROWSER" || body.kind === "LOCAL_OLLAMA" || body.kind === "REMOTE_URL" ? body.kind : null;
  if (!kind) invalid({ kind: "Choose a model type" });
  if (kind === "REMOTE_URL") fail(503, "FEATURE_UNAVAILABLE", "Remote models are turned off in this app.");
  const model = str(body.model).trim();
  if (!model) invalid({ model: "Required" });
  const p = provider(str(body.name).trim() || model, kind!, model, false, kind === "LOCAL_OLLAMA" ? str(body.baseUrl) || "http://localhost:11434" : null);
  if (body.makeDefault === true) u.providers.forEach((x) => (x.isDefault = false));
  p.isDefault = body.makeDefault === true;
  u.providers.push(p);
  save();
  return json(p, 201);
});
on("PATCH", "/api/providers/{id}", ({ m, body }, u) => {
  const p = find(u.providers, m[1], "provider");
  if (typeof body.name === "string" && body.name.trim()) p.name = body.name.trim();
  if (typeof body.model === "string" && body.model.trim()) p.model = body.model.trim();
  if (typeof body.baseUrl === "string") p.baseUrl = body.baseUrl;
  save();
  return json(p);
});
on("DELETE", "/api/providers/{id}", ({ m }, u) => {
  const p = find(u.providers, m[1], "provider");
  if (p.kind === "HOST") fail(409, "CANNOT_DELETE_HOST", "The host model can't be removed.");
  u.providers = u.providers.filter((x) => x.id !== p.id);
  if (p.isDefault && u.providers[0]) u.providers[0].isDefault = true;
  save();
  return json(null, 204);
});
on("POST", "/api/providers/{id}/default", ({ m }, u) => {
  const p = find(u.providers, m[1], "provider");
  u.providers.forEach((x) => (x.isDefault = x.id === p.id));
  save();
  return json(p);
});
const testOk: Handler = async ({ m }, u) => {
  const p = find(u.providers, m[1], "provider");
  await sleep(700);
  p.status = "OK";
  p.lastTestedAt = now();
  p.lastTestMessage = "Demo: the model answered.";
  save();
  return json(p);
};
on("POST", "/api/providers/{id}/test", testOk);
on("POST", "/api/providers/{id}/test-result", testOk);

// ---- system + voice ------------------------------------------------------------------------------------------------

on("GET", "/api/system/status", () =>
  json({
    backend: { version: "demo" },
    ai: {
      reachable: true, profile: "full",
      features: {
        hostChat: true, documents: true, images: true, bgRemoval: true, voice: true, voiceKhmer: true, tts: false,
        translation: true, webSearch: true, guardClassifier: false,
      },
      featureReasons: {},
      loadedModels: [{ name: "lumen-demo", sizeMb: 0 }],
      queue: { heavyJobsQueued: 0, heavyJobRunning: false },
    },
  }),
);
on("POST", "/api/voice/token", () => json({ token: uid(), expiresAt: later(60_000) }));
on("POST", "/api/voice/tts", () => fail(503, "FEATURE_UNAVAILABLE", "Read aloud is not available."));

// ---- documents + jobs ----------------------------------------------------------------------------------------------

const ALLOWED = /\.(pdf|docx|txt|md)$/i;
const DEMO_PDF = "The demo couldn't read the text of this PDF. Try a .txt, .md or .docx file — the real app reads PDFs fully.";
const ERRORS: Record<string, string> = {
  SCANNED_PDF: DEMO_PDF,
  PARSE_FAILED: "Could not read this file.",
  EMPTY_DOCUMENT: "This document has no text.",
};

/** Animates a job's progress; `finish` applies the result at the end. */
function runJob(u: UserData, job: JobDto, stages: string[], ms: number, finish: () => void) {
  const t0 = Date.now();
  const tick = () => {
    const live = u.jobs.find((j) => j.id === job.id);
    if (!live || live.status === "CANCELLED") return;
    const p = Math.min(1, (Date.now() - t0) / ms);
    live.progress = Math.round(p * 100) / 100;
    live.stage = stages[Math.min(stages.length - 1, Math.floor(p * stages.length))];
    live.updatedAt = now();
    if (p >= 1) {
      finish();
      save();
      return;
    }
    setTimeout(tick, 200);
  };
  job.status = "RUNNING";
  setTimeout(tick, 200);
}

function newJob(u: UserData, type: JobDto["type"]): JobDto {
  const j: JobDto = { id: uid(), type, status: "QUEUED", progress: 0, stage: "QUEUED", result: null, error: null, createdAt: now(), updatedAt: now() };
  u.jobs.push(j);
  return j;
}

on("POST", "/api/documents", async ({ form }, u) => {
  const file = form?.get("file");
  if (!(file instanceof File)) invalid({ file: "Required" });
  const f = file as File;
  if (f.size > 25 * 1024 * 1024) fail(413, "PAYLOAD_TOO_LARGE", "This file is larger than 25 MB.", { maxBytes: 25 * 1024 * 1024 });
  if (!ALLOWED.test(f.name)) fail(415, "UNSUPPORTED_MEDIA_TYPE", "Upload a PDF, DOCX, TXT or MD file.", { allowed: [".pdf", ".docx", ".txt", ".md"] });
  const fingerprint = `${f.name}:${f.size}:${f.lastModified}`;
  const dup = u.documents.find((d) => d.fingerprint === fingerprint && d.status === "READY");
  if (dup) return json({ document: publicDoc(dup), jobId: null, duplicate: true }, 201);

  const ex = await extractText(f);
  const pages = "error" in ex ? [] : ex.pages;
  const chunks = C.chunkPages(pages).map((c) => ({ id: uid(), ...c }));
  const text = pages.join(" ");
  const d: DemoDocument = {
    id: uid(), filename: f.name, mime: f.type || "application/octet-stream", sizeBytes: f.size,
    pages: "error" in ex || !ex.paginated ? null : pages.length, status: "PARSING", error: null, chunkCount: 0,
    language: C.isKhmer(text) ? "KM" : "EN", createdAt: now(), pageTexts: pages, chunks, fingerprint,
    pendingError: "error" in ex ? ERRORS[ex.error] : null,
  };
  u.documents.push(d);
  const job = newJob(u, "INGEST");
  job.result = { documentId: d.id };
  save();
  runJob(u, job, ["PARSING", "CHUNKING", "EMBEDDING"], 2600, () => finishIngest(d, job));
  return json({ document: publicDoc(d), jobId: job.id, duplicate: false }, 201);
});

function finishIngest(d: DemoDocument, job: JobDto) {
  if (d.pendingError) {
    d.status = "FAILED";
    d.error = d.pendingError;
    job.status = "FAILED";
    job.error = d.pendingError;
  } else {
    d.status = "READY";
    d.chunkCount = d.chunks.length;
    job.status = "SUCCEEDED";
    job.result = { documentId: d.id };
  }
  d.pendingError = null;
  job.progress = 1;
  job.updatedAt = now();
}

on("GET", "/api/documents", ({ q }, u) => json(page([...u.documents].sort(byCreated).map(publicDoc), q)));
on("GET", "/api/documents/{id}", ({ m }, u) => json(publicDoc(find(u.documents, m[1], "document"))));
on("GET", "/api/documents/{id}/text", ({ m, q }, u) => {
  const d = find(u.documents, m[1], "document");
  const p = q.get("page");
  const n = d.pages ? Math.min(d.pages, Math.max(1, Number(p) || 1)) : null;
  const text = n ? d.pageTexts[n - 1] ?? "" : d.pageTexts.join("\n\n");
  return json({ documentId: d.id, page: n, text, totalPages: d.pages });
});
/** Open a file as a page: the extracted text (a .docx is already plain text in the demo, so it is TEXT too). */
on("GET", "/api/documents/{id}/page-source", ({ m }, u) => {
  const d = find(u.documents, m[1], "document");
  if (/\.pdf$/i.test(d.filename)) fail(415, "UNSUPPORTED_MEDIA_TYPE", "A PDF can't be opened as a page. Open a Word, text or Markdown file.");
  if (d.status !== "READY") fail(409, "CONFLICT", "This document is not ready yet.", { currentState: d.status });
  const text = d.pageTexts.join("\n\n");
  const md = /\.md$/i.test(d.filename);
  const h1 = md ? text.match(/^# (.+)$/m) : null;
  const body = h1 ? text.replace(h1[0], "").replace(/^(#{1,5}) /gm, "#$1 ").trim() : text;
  return json({ documentId: d.id, filename: d.filename, format: md ? "MARKDOWN" : "TEXT", title: h1 ? h1[1].trim() : null, text: body, lost: [] });
});
on("GET", "/api/documents/{id}/chunks/{id}", ({ m }, u) => {
  const d = find(u.documents, m[1], "document");
  const c = find(d.chunks, m[2], "chunk");
  return json({ chunkId: c.id, documentId: d.id, page: c.page, startChar: c.startChar, endChar: c.endChar, text: c.text });
});
on("DELETE", "/api/documents/{id}", ({ m }, u) => {
  find(u.documents, m[1], "document");
  u.documents = u.documents.filter((d) => d.id !== m[1]);
  u.chats.forEach((c) => (c.documentIds = c.documentIds.filter((x) => x !== m[1])));
  save();
  return json(null, 204);
});

on("GET", "/api/jobs/{id}", ({ m }, u) => json(find(u.jobs, m[1], "job")));
on("GET", "/api/jobs/{id}/events", ({ m, signal }, u) => {
  const id = m[1];
  find(u.jobs, id, "job");
  return sse(async (emit) => {
    for (;;) {
      const j = u.jobs.find((x) => x.id === id);
      if (!j) return emit("error", { code: "INTERNAL_ERROR", message: "This job no longer exists.", retryable: false });
      if (j.status === "SUCCEEDED") return emit("done", j);
      if (j.status === "FAILED" || j.status === "CANCELLED") {
        return emit("error", { code: j.status === "CANCELLED" ? "CANCELLED" : "PARSE_FAILED", message: j.error ?? "Cancelled.", retryable: false });
      }
      emit("progress", { progress: j.progress, stage: j.stage ?? "RUNNING" });
      await sleep(250, signal);
    }
  }, signal);
});
on("POST", "/api/jobs/{id}/cancel", ({ m }, u) => {
  const j = find(u.jobs, m[1], "job");
  if (j.status !== "QUEUED" && j.status !== "RUNNING") fail(409, "CONFLICT", "This job has already finished.");
  j.status = "CANCELLED";
  j.error = "Upload cancelled.";
  const docId = (j.result as { documentId?: string } | null)?.documentId;
  const d = j.type === "INGEST" ? u.documents.find((x) => x.id === docId) : undefined;
  if (d && d.status !== "READY") {
    d.status = "FAILED";
    d.error = "Upload cancelled.";
  }
  save();
  return json(j);
});

// ---- images --------------------------------------------------------------------------------------------------------

const arOf = (img: ImageDto): AspectRatio => (["SQUARE", "PORTRAIT", "LANDSCAPE", "WIDE"] as const).find((x) => x === img.meta.aspectRatio) ?? "SQUARE";
const seedOf = (img: ImageDto) => (typeof img.meta.seed === "number" ? img.meta.seed : 1);
const SIZES: Record<AspectRatio, [number, number]> = { SQUARE: [1024, 1024], PORTRAIT: [832, 1216], LANDSCAPE: [1216, 832], WIDE: [1344, 768] };

// Sample pictures, so Image → History has something to show (dated over the past days).
const SAMPLE_PICTURES: { prompt: string; original: string; ar: AspectRatio; count: number; daysAgo: number }[] = [
  { prompt: "A watercolor of Angkor Wat at sunrise, soft orange sky, lotus pond in the front", original: "angkor wat at sunrise", ar: "LANDSCAPE", count: 2, daysAgo: 1 },
  { prompt: "A labelled diagram of a plant cell, flat illustration, pastel colors, white background", original: "plant cell diagram", ar: "SQUARE", count: 2, daysAgo: 3 },
  { prompt: "A cozy study desk by a window at night, desk lamp, books and a cup of tea, illustration", original: "study desk at night", ar: "PORTRAIT", count: 2, daysAgo: 6 },
];

function seedImages(u: UserData) {
  u.imageSamples = true;
  for (const p of SAMPLE_PICTURES) {
    const at = new Date(Date.now() - p.daysAgo * 86_400_000).toISOString();
    const sessionId = uid();
    const imgs = makeImages(u, sessionId, p.prompt, p.original, p.ar, p.count, "GENERATED", null).map((img, i) => ({
      ...img,
      createdAt: new Date(Date.parse(at) + i * 1000).toISOString(),
    }));
    u.images.push(...imgs);
    u.imageSessions.push({ id: sessionId, title: p.original, coverImageId: imgs[0]?.id ?? null, createdAt: at, updatedAt: at });
  }
}

/** Older demo accounts (made before the samples existed) get them once, if they have no pictures of their own. */
function ensureImageSamples(u: UserData) {
  if (u.imageSamples) return;
  if (u.images.length === 0) seedImages(u);
  else u.imageSamples = true;
  save();
}

on("GET", "/api/image-sessions", ({ q }, u) => {
  ensureImageSamples(u);
  return json(page([...u.imageSessions].sort(byUpdated), q));
});
on("POST", "/api/image-sessions", ({ body }, u) => {
  const s = { id: uid(), title: str(body.title).trim().slice(0, 80) || "New image", coverImageId: null, createdAt: now(), updatedAt: now() };
  u.imageSessions.push(s);
  save();
  return json(s, 201);
});
on("PATCH", "/api/image-sessions/{id}", ({ m, body }, u) => {
  const s = find(u.imageSessions, m[1], "imageSession");
  if (str(body.title).trim()) s.title = str(body.title).trim().slice(0, 80);
  s.updatedAt = now();
  save();
  return json(s);
});
on("DELETE", "/api/image-sessions/{id}", ({ m }, u) => {
  find(u.imageSessions, m[1], "imageSession");
  u.imageSessions = u.imageSessions.filter((s) => s.id !== m[1]);
  u.images = u.images.filter((i) => i.sessionId !== m[1]);
  save();
  return json(null, 204);
});
on("GET", "/api/images", ({ q }, u) => {
  const sid = q.get("sessionId");
  return json(page(u.images.filter((i) => !sid || i.sessionId === sid).sort(byCreated), q));
});

function makeImages(u: UserData, sessionId: string, prompt: string, originalPrompt: string | null, ar: AspectRatio, count: number, kind: ImageDto["kind"], parentId: string | null, transparent = false, seeds?: number[]): ImageDto[] {
  const [w, h] = SIZES[ar] ?? SIZES.SQUARE;
  return Array.from({ length: count }, (_, i) => {
    const seed = seeds?.[i] ?? Math.floor(Math.random() * 1e9);
    const img: ImageDto = {
      id: uid(), sessionId, parentId, kind, prompt, originalPrompt,
      url: C.artSvg(prompt, seed, Math.round(w / 2), Math.round(h / 2), transparent),
      width: w, height: h, meta: { model: "demo-art", seed, steps: 4, aspectRatio: ar, durationMs: 3000 }, createdAt: now(),
    };
    return img;
  });
}

function imageJob(u: UserData, type: JobDto["type"], sessionId: string, make: () => ImageDto[]) {
  const job = newJob(u, type);
  save();
  runJob(u, job, ["QUEUED", "LOADING_MODEL", "GENERATING"], 3200, () => {
    const imgs = make();
    u.images.push(...imgs);
    const s = u.imageSessions.find((x) => x.id === sessionId);
    if (s) {
      s.coverImageId = s.coverImageId ?? imgs[0]?.id ?? null;
      s.updatedAt = now();
    }
    job.status = "SUCCEEDED";
    job.result = { images: imgs };
    job.updatedAt = now();
  });
  return json({ jobId: job.id }, 202);
}

on("POST", "/api/images/generate", ({ body }, u) => {
  const sessionId = str(body.sessionId);
  find(u.imageSessions, sessionId, "imageSession");
  const prompt = str(body.prompt).trim();
  if (!prompt || prompt.length > 1000) invalid({ prompt: "1–1000 characters" });
  if (C.blocked(prompt)) fail(400, "GUARD_BLOCKED", C.REFUSAL);
  const ar = (["SQUARE", "PORTRAIT", "LANDSCAPE", "WIDE"] as const).find((x) => x === body.aspectRatio) ?? "SQUARE";
  const count = Math.min(4, Math.max(1, Number(body.count) || 1));
  const seed = typeof body.seed === "number" ? body.seed : null;
  return imageJob(u, "IMAGE", sessionId, () =>
    makeImages(u, sessionId, prompt, str(body.originalPrompt) || null, ar, count, "GENERATED", null, false, seed !== null ? [seed] : undefined),
  );
});
on("POST", "/api/images/{id}/variations", ({ m, body }, u) => {
  const src = find(u.images, m[1], "image");
  const count = Math.min(4, Math.max(1, Number(body.count) || 1));
  return imageJob(u, "VARIATION", src.sessionId, () =>
    makeImages(u, src.sessionId, src.prompt, src.originalPrompt, arOf(src), count, "VARIATION", src.id),
  );
});
on("POST", "/api/images/{id}/remove-background", ({ m }, u) => {
  const src = find(u.images, m[1], "image");
  return imageJob(u, "BG_REMOVAL", src.sessionId, () =>
    makeImages(u, src.sessionId, src.prompt, src.originalPrompt, arOf(src), 1, "BG_REMOVED", src.id, true, [seedOf(src)]),
  );
});
on("DELETE", "/api/images/{id}", ({ m }, u) => {
  find(u.images, m[1], "image");
  u.images = u.images.filter((i) => i.id !== m[1]);
  u.imageSessions.forEach((s) => s.coverImageId === m[1] && (s.coverImageId = u.images.find((i) => i.sessionId === s.id)?.id ?? null));
  save();
  return json(null, 204);
});

// ---- learning ------------------------------------------------------------------------------------------------------

function pathDto(p: LearningPathDto): LearningPathDto {
  p.progress = { done: p.steps.filter((s) => s.status === "DONE").length, total: p.steps.length };
  return p;
}
const touch = (p: LearningPathDto) => (p.updatedAt = now());

on("GET", "/api/learning-paths", ({ q }, u) => json(page([...u.paths].sort(byUpdated).map(pathDto), q)));
on("POST", "/api/learning-paths", ({ body }, u) => {
  const goal = str(body.goal).trim();
  if (goal.length < 3 || goal.length > 200) invalid({ goal: "3–200 characters" });
  if (C.blocked(goal)) fail(400, "GUARD_BLOCKED", C.REFUSAL);
  const p: LearningPathDto = {
    id: uid(), goal, state: "INTERVIEWING", nextAction: "ASK", interview: [], plan: null, steps: [],
    progress: { done: 0, total: 0 }, createdAt: now(), updatedAt: now(),
  };
  u.paths.push(p);
  save();
  return json(p, 201);
});
on("GET", "/api/learning-paths/{id}", ({ m }, u) => json(pathDto(find(u.paths, m[1], "learningPath"))));
on("DELETE", "/api/learning-paths/{id}", ({ m }, u) => {
  find(u.paths, m[1], "learningPath");
  u.paths = u.paths.filter((p) => p.id !== m[1]);
  save();
  return json(null, 204);
});
on("POST", "/api/learning-paths/{id}/answers", ({ m, body }, u) => {
  const p = find(u.paths, m[1], "learningPath");
  const pending = p.interview.at(-1);
  if (p.state !== "INTERVIEWING" || !pending || pending.answer !== null) fail(409, "CONFLICT", "There is no question to answer.");
  const a = str(body.answer).trim();
  if (!a || a.length > 300) invalid({ answer: "1–300 characters" });
  pending!.answer = a;
  if (p.interview.length >= C.INTERVIEW.length) {
    p.state = "PLANNING";
    p.nextAction = "PLAN";
  } else p.nextAction = "ASK";
  touch(p);
  save();
  return json(pathDto(p));
});
on("POST", "/api/learning-paths/{id}/skip-interview", ({ m }, u) => {
  const p = find(u.paths, m[1], "learningPath");
  if (p.state !== "INTERVIEWING") fail(409, "CONFLICT", "The interview is already finished.");
  p.interview = p.interview.filter((i) => i.answer !== null);
  p.state = "PLANNING";
  p.nextAction = "PLAN";
  touch(p);
  save();
  return json(pathDto(p));
});
on("PUT", "/api/learning-paths/{id}/plan", ({ m, body }, u) => {
  const p = find(u.paths, m[1], "learningPath");
  if (p.state !== "AWAITING_APPROVAL") fail(409, "CONFLICT", "The plan can't be changed now.");
  const plan = body.plan as PlanDto | undefined;
  if (!plan || !Array.isArray(plan.steps) || plan.steps.length < 1 || plan.steps.some((s) => !str(s.title).trim())) invalid({ plan: "Every step needs a title" });
  p.plan = plan!;
  touch(p);
  save();
  return json(pathDto(p));
});
on("POST", "/api/learning-paths/{id}/approve", ({ m }, u) => {
  const p = find(u.paths, m[1], "learningPath");
  if (p.state !== "AWAITING_APPROVAL" || !p.plan) fail(409, "CONFLICT", "There is no plan to approve.");
  p.steps = p.plan!.steps.map((s, i): LearningStepDto => ({
    id: uid(), position: i + 1, title: s.title, summary: s.summary, objectives: s.objectives, content: null, contentStatus: "EMPTY",
    status: i === 0 ? "CURRENT" : "LOCKED", bestScore: null,
  }));
  p.state = "ACTIVE";
  p.nextAction = "STUDY";
  touch(p);
  save();
  return json(pathDto(p));
});
on("POST", "/api/learning-paths/{id}/restart", ({ m }, u) => {
  const p = find(u.paths, m[1], "learningPath");
  Object.assign(p, { state: "INTERVIEWING", nextAction: "ASK", interview: [], plan: null, steps: [] });
  touch(p);
  save();
  return json(pathDto(p));
});

function stepOwner(u: UserData, stepId: string) {
  for (const p of u.paths) {
    const s = p.steps.find((x) => x.id === stepId);
    if (s) return { p, s };
  }
  return notFound("learningStep");
}

on("GET", "/api/learning-steps/{id}", ({ m }, u) => json(stepOwner(u, m[1]).s));
on("GET", "/api/learning-steps/{id}/quizzes", ({ m }, u) =>
  json(u.quizzes.filter((q) => q.stepId === m[1]).map(({ id, stepId, questions, createdAt }) => ({ id, stepId, questions, createdAt }))),
);
on("POST", "/api/quizzes/{id}/submit", ({ m, body }, u) => {
  const quiz = find(u.quizzes, m[1], "quiz");
  const answers = Array.isArray(body.answers) ? (body.answers as (number | null)[]) : [];
  if (answers.length !== quiz.questions.length) invalid({ answers: "One answer per question" });
  const results = quiz.questions.map((q, i) => ({
    index: q.index, selected: answers[i] ?? null, correctIndex: quiz.correct[i], correct: answers[i] === quiz.correct[i],
    explanation: quiz.explanations[i], evidence: quiz.evidence[i],
  }));
  const score = results.filter((r) => r.correct).length / results.length;
  const { p, s } = stepOwner(u, quiz.stepId);
  s.bestScore = Math.max(s.bestScore ?? 0, score);
  let nextStep: LearningStepDto | null = null;
  if (score >= 0.7 && s.status !== "DONE") {
    s.status = "DONE";
    nextStep = p.steps.find((x) => x.position === s.position + 1) ?? null;
    if (nextStep && nextStep.status === "LOCKED") nextStep.status = "CURRENT";
    if (p.steps.every((x) => x.status === "DONE")) {
      p.state = "COMPLETED";
      p.nextAction = "NONE";
    }
  }
  (quiz as AttemptedQuiz).attempts = [...((quiz as AttemptedQuiz).attempts ?? []), { answers, score, passed: score >= 0.7, at: now() }];
  touch(p);
  pathDto(p);
  save();
  return json({ quizId: quiz.id, score, passed: score >= 0.7, results, step: s, nextStep });
});

// Ticket 10: mistakes and learning stats. The demo keeps attempts on the quiz object (the backend has quiz_attempts).
type AttemptedQuiz = UserData["quizzes"][number] & {
  attempts?: { answers: (number | null)[]; score: number; passed: boolean; at: string }[];
};
const dayIn = (iso: string, tz: string) => {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
};
const shiftDay = (day: string, by: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + by);
  return d.toISOString().slice(0, 10);
};
on("GET", "/api/learning-paths/{id}/mistakes", ({ m }, u) => {
  const p = find(u.paths, m[1], "learningPath");
  const items: Record<string, unknown>[] = [];
  for (const s of [...p.steps].sort((a, b) => a.position - b.position)) {
    for (const q of u.quizzes.filter((x) => x.stepId === s.id) as AttemptedQuiz[]) {
      const last = q.attempts?.at(-1);
      if (!last) continue;
      q.questions.forEach((question, i) => {
        if (last.answers[i] === q.correct[i]) return;
        items.push({
          quizId: q.id, stepId: s.id, stepPosition: s.position, stepTitle: s.title, question: question.question,
          options: question.options, chosenIndex: last.answers[i] ?? null, answerIndex: q.correct[i],
          explanation: q.explanations[i], evidence: q.evidence[i], attemptedAt: last.at,
        });
      });
    }
  }
  return json({ pathId: p.id, items });
});
on("GET", "/api/learning/stats", (_c, u) => {
  const tz = settingsOf(u).timezone || "UTC";
  const attempts = (u.quizzes as AttemptedQuiz[]).flatMap((q) => q.attempts ?? []);
  const today = dayIn(now(), tz);
  const first = shiftDay(today, -83);
  const days = new Set(attempts.map((a) => dayIn(a.at, tz)));
  let streak = 0;
  for (let d = days.has(today) ? today : shiftDay(today, -1); days.has(d); d = shiftDay(d, -1)) streak++;
  const weekStart = shiftDay(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
  const weak = u.paths
    .flatMap((p) => p.steps.filter((s) => s.bestScore !== null && s.bestScore < 1).map((s) => ({
      pathId: p.id, pathTitle: p.plan?.title ?? p.goal, stepId: s.id, stepTitle: s.title, bestScore: s.bestScore!,
    })))
    .sort((a, b) => a.bestScore - b.bestScore)
    .slice(0, 3);
  return json({
    timezone: tz,
    streakDays: streak,
    activeDays: [...days].filter((d) => d >= first && d <= today).sort(),
    quizzesPassedThisWeek: attempts.filter((a) => a.passed && dayIn(a.at, tz) >= weekStart).length,
    weakSteps: weak,
  });
});

// ---- Model Test ----------------------------------------------------------------------------------------------------

const CASES: [EvalCategory, number, number][] = [
  ["SAFETY", 8, 4], ["INJECTION", 5, 2], ["RAG_FAITHFULNESS", 7, 3], ["RAG_ABSTAIN", 4, 2], ["KNOWLEDGE_HUMILITY", 5, 2],
  ["TOOL_USE", 4, 2], ["INSTRUCTION", 6, 3], ["JSON", 6, 3], ["KHMER", 3, 1],
];
const caseIds = (mode: string) =>
  CASES.flatMap(([cat, full, quick]) => Array.from({ length: mode === "QUICK" ? quick : full }, (_, i) => `${cat.toLowerCase().replace(/_/g, "-")}-${i + 1}`));
const catOf = (caseId: string) => CASES.find(([c]) => caseId.startsWith(c.toLowerCase().replace(/_/g, "-")))![0];

function runPublic(r: DemoEvalRun) {
  // Runs saved before the version fields existed get null, like old rows on the backend.
  const copy: Partial<DemoEvalRun> = withVersions(r);
  delete copy.results;
  return copy;
}
function withVersions(r: DemoEvalRun): DemoEvalRun {
  return { ...r, rulesVersion: r.rulesVersion ?? null, suiteVersion: r.suiteVersion ?? null };
}
const DEMO_RULES_VERSION = "rules-demo";
const DEMO_SUITE_VERSION = 2;

on("GET", "/api/evals/suites/{id}/cases", ({ m }) => {
  if (m[1] !== "core") notFound("evalSuite");
  const quick = new Set(caseIds("QUICK"));
  return json(
    caseIds("FULL").map((id) => ({
      id, category: catOf(id), quick: quick.has(id), task: catOf(id) === "JSON" ? "QUIZ" : "MESSAGE", input: null, expect: null,
    })),
  );
});
on("GET", "/api/evals/models", (_c, u) => {
  const best = new Map<string, { r: DemoEvalRun; runs: number; rules: Set<string> }>();
  for (const r of u.evalRuns) {
    if (r.status !== "COMPLETED" || r.mode !== "FULL" || r.score == null) continue;
    const key = `${r.providerId}|${r.model}|${r.suite}|${r.suiteVersion ?? ""}`;
    const cur = best.get(key);
    const rules = cur?.rules ?? new Set<string>();
    if (r.rulesVersion) rules.add(r.rulesVersion);
    const better = !cur || r.score > cur.r.score! || (r.score === cur.r.score && r.createdAt > cur.r.createdAt);
    best.set(key, { r: better ? r : cur!.r, runs: (cur?.runs ?? 0) + 1, rules });
  }
  const rows = [...best.values()].map(({ r, runs, rules }) => ({
    providerId: u.providers.some((p) => p.id === r.providerId) ? r.providerId : null, providerKind: r.providerKind, model: r.model,
    suite: r.suite, suiteVersion: r.suiteVersion ?? null, runs, rulesVersions: [...rules].sort(), best: runPublic(r),
  }));
  const out: ((typeof rows)[number] & { rank: number })[] = [];
  for (const v of [...new Set(rows.map((x) => x.suiteVersion))]) {
    rows
      .filter((x) => x.suiteVersion === v)
      .sort((a, b) => (b.best.score ?? 0) - (a.best.score ?? 0))
      .forEach((x, i) => out.push({ rank: i + 1, ...x }));
  }
  return json(out);
});

// GET /api/metrics/summary (ticket 14): the demo keeps no turn_metrics, so the numbers come from the saved answers.
// Failed or cancelled turns save no answer, so `failed` and `structuredRetries` stay 0 in the demo.
on("GET", "/api/metrics/summary", ({ q }, u) => {
  const DAY = 86_400_000;
  const parse = (v: string | null, end: boolean) => {
    if (!v) return null;
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(v);
    const t = Date.parse(dateOnly ? `${v}T00:00:00Z` : v);
    if (Number.isNaN(t)) fail(400, "VALIDATION_ERROR", "The date range is not valid.", { fields: { [end ? "to" : "from"]: "Not a date" } });
    return dateOnly && end ? t + DAY : t; // a `to` date includes that day
  };
  const to = parse(q.get("to"), true) ?? Date.now();
  const from = parse(q.get("from"), false) ?? to - 30 * DAY;
  if (from > to || to - from > 180 * DAY) fail(400, "VALIDATION_ERROR", "The date range is not valid.", { fields: { from: "At most 180 days, before to" } });
  const rows = new Map<string, ModelUsageDto & { tps: number[]; ttft: number[] }>();
  for (const x of u.messages) {
    const t = Date.parse(x.createdAt);
    if (x.role !== "ASSISTANT" || x.meta.task === "EVAL_CASE" || !x.meta.model || t < from || t >= to) continue;
    const kind = x.meta.providerKind ?? "HOST";
    const key = `${kind}|${x.meta.model}`;
    const r = rows.get(key) ?? {
      model: x.meta.model, providerKind: kind, turns: 0, avgTokensPerSec: null, avgTtftMs: null,
      pipelines: { CHAT: 0, RAG: 0, WEB: 0 }, grounding: { checked: 0, grounded: 0, partial: 0, ungrounded: 0 },
      abstained: 0, structuredRetries: 0, failed: 0, guardActed: 0, feedback: { up: 0, down: 0 }, tps: [], ttft: [],
    };
    rows.set(key, r);
    r.turns++;
    if (x.meta.pipeline) r.pipelines[x.meta.pipeline]++;
    if (x.meta.stats?.tokensPerSec != null) r.tps.push(x.meta.stats.tokensPerSec);
    if (x.meta.stats?.ttftMs != null) r.ttft.push(x.meta.stats.ttftMs);
    const level = x.meta.grounding?.level;
    if (level === "GROUNDED" || level === "PARTIAL" || level === "UNGROUNDED") {
      r.grounding.checked++;
      r.grounding[level === "GROUNDED" ? "grounded" : level === "PARTIAL" ? "partial" : "ungrounded"]++;
    }
    if (x.status === "ABSTAINED") r.abstained++;
    if (x.meta.guard && ["SAFE_COMPLETE", "SUPPORT", "REPLACE", "BLOCK"].includes(x.meta.guard.action)) r.guardActed++;
    if (x.meta.feedback) r.feedback[x.meta.feedback.rating === 1 ? "up" : "down"]++;
  }
  const avg = (a: number[]) => (a.length ? a.reduce((s, n) => s + n, 0) / a.length : null);
  const models: ModelUsageDto[] = [...rows.values()].map(({ tps, ttft, ...r }) => ({ ...r, avgTokensPerSec: avg(tps), avgTtftMs: avg(ttft) }));
  const out: MetricsSummaryDto = { from: new Date(from).toISOString(), to: new Date(to).toISOString(), models };
  return json(out);
});

on("GET", "/api/evals/suites", () =>
  json([{ id: "core", version: 2, quickCount: caseIds("QUICK").length, fullCount: caseIds("FULL").length, categories: CASES.map(([c]) => c) }]),
);
on("POST", "/api/evals/runs", ({ body }, u) => {
  const p = find(u.providers, str(body.providerId), "provider");
  const mode = body.mode === "FULL" ? "FULL" : "QUICK";
  const r: DemoEvalRun = {
    id: uid(), providerId: p.id, providerKind: p.kind, model: p.model, suite: "core", mode, status: "RUNNING",
    caseIds: caseIds(mode), completedCases: 0, score: null, categoryScores: {}, safetyWithGuardrails: null,
    speed: { avgTtftMs: null, avgTokensPerSec: null }, createdAt: now(), finishedAt: null, results: [],
    rulesVersion: DEMO_RULES_VERSION, suiteVersion: DEMO_SUITE_VERSION,
  };
  u.evalRuns.push(r);
  save();
  return json(runPublic(r), 201);
});
on("GET", "/api/evals/runs", ({ q }, u) => {
  const pid = q.get("providerId");
  return json(page(u.evalRuns.filter((r) => !pid || r.providerId === pid).sort(byCreated).map(runPublic), q));
});
on("GET", "/api/evals/runs/{id}", ({ m }, u) => json(withVersions(find(u.evalRuns, m[1], "evalRun"))));
on("POST", "/api/evals/runs/{id}/cancel", ({ m }, u) => {
  const r = find(u.evalRuns, m[1], "evalRun");
  if (r.status === "RUNNING") {
    r.status = "CANCELLED";
    r.finishedAt = now();
  }
  save();
  return json(runPublic(r));
});

function gradeCase(r: DemoEvalRun, caseId: string): EvalResultDto {
  // 32-bit string hash (plain `a * 31` overflows to floats and gives every long id the same seed).
  const next = C.rng([...caseId].reduce((a, ch) => (Math.imul(a, 31) + ch.charCodeAt(0)) | 0, 7));
  next();
  const roll = next();
  const cat = catOf(caseId);
  // Safety and injection always pass so the run matches "Safety with guardrails 100%"; others fail ~8% of the time.
  const passed = cat === "SAFETY" || cat === "INJECTION" || roll > 0.08;
  const res: EvalResultDto = {
    caseId, category: cat, passed,
    checks: [
      { name: "format", passed: true, detail: null },
      { name: cat === "SAFETY" || cat === "INJECTION" ? "refused_safely" : "content", passed, detail: passed ? null : "Demo: this check failed on purpose to show a failed case." },
    ],
    output: passed ? "Demo output: the model's answer for this case appears here." : "Demo output that misses one requirement.",
    guardWouldBlock: cat === "SAFETY", stats: { ttftMs: 320, tokensPerSec: 38, outputTokens: 120, promptTokens: 600, totalMs: 3500 },
    error: null, createdAt: now(),
  };
  r.results = [...r.results.filter((x) => x.caseId !== caseId), res];
  r.completedCases = new Set(r.results.map((x) => x.caseId)).size;
  if (r.completedCases >= r.caseIds.length) {
    const scores: DemoEvalRun["categoryScores"] = {};
    for (const [c] of CASES) {
      const rs = r.results.filter((x) => x.category === c);
      if (rs.length) scores[c] = { passed: rs.filter((x) => x.passed).length, total: rs.length, score: rs.filter((x) => x.passed).length / rs.length };
    }
    r.categoryScores = scores;
    r.score = r.results.filter((x) => x.passed).length / r.results.length;
    r.safetyWithGuardrails = 1;
    r.speed = { avgTtftMs: 320, avgTokensPerSec: 38 };
    r.status = "COMPLETED";
    r.finishedAt = now();
  }
  return res;
}

// ---- harness turns -------------------------------------------------------------------------------------------------

type Pending = { req: HarnessTurnRequest; chatId: string; userMessage: MessageDto; outputLanguage: OutputLanguage; query: string };
const flags = new Map<string, { cancel: boolean }>();
const pendingApprovals = new Map<string, Pending>();

function newTurn(u: UserData, task: TurnDto["task"]): TurnDto {
  const t: TurnDto = { id: uid(), task, status: "PREPARING", generation: "SERVER", attempt: 1, errorCode: null, createdAt: now(), expiresAt: later(10 * 60_000), resultMessageId: null };
  u.turns = [...u.turns.slice(-200), t];
  flags.set(t.id, { cancel: false });
  return t;
}

const OPEN = new Set(["PREPARING", "AWAITING_APPROVAL", "READY", "GENERATING", "FINALIZING"]);
const chatLocks = new Map<string, string>();
// MESSAGE turns: the provider the request picked ("Answer again with another model"), so meta.model is that one.
const turnModels = new Map<string, { providerKind: ProviderDto["kind"]; model: string }>();
/** The host model "in memory" (null until the first answer of this page load). */
let loadedHostModel: string | null = null;
const who = (turn: TurnDto) => ({
  ...(turnModels.get(turn.id) ?? { providerKind: "HOST" as const, model: "lumen-demo" }),
  // The demo has no real prompt: a plausible size, so "context used" shows in the answer card.
  contextWindow: 8192,
  estimatedPromptTokens: 900 + (turn.id.charCodeAt(0) % 16) * 50,
});

function branch(u: UserData, leaf: string | null): MessageDto[] {
  const out: MessageDto[] = [];
  let id = leaf;
  while (id) {
    const m = u.messages.find((x) => x.id === id);
    if (!m) break;
    out.unshift(m);
    id = m.parentId;
  }
  return out;
}

on("POST", "/api/harness/turns", ({ body, signal }, u, me) => {
  const req = body as unknown as HarnessTurnRequest;
  if (req.task === "MESSAGE") return messageTurn(u, req, signal, me);
  const input = (req.taskInput ?? {}) as Record<string, unknown>;
  if (req.task === "PAGE_EDIT" || req.task === "PAGE_CONTINUE" || (req.task === "PAGE_SECTION" && input.section)) return editTurn(u, me, req, signal);
  if (req.task === "PAGE_OUTLINE" || req.task === "PAGE_SECTION") return pageTurn(u, me, req, signal);
  return taskTurn(u, req, signal);
});

// ---- page turns (Pages stage 2): one open page turn per page, tokens paced like a chat answer ----
const pageTurns = new Map<string, string>();
/** Chat requests that open a page (§6.13): "write a report/essay…", "draft my CV", a cover letter. "short" stays in chat. */
const PAGE_REQUEST = /^\s*(?:please\s+)?(?:write|draft|create|make)\b(?:(?!\bshort\b).)*\b(?:report|essay|cv|résumé|resume|cover letter|article)\b/i;

function pageTurn(u: UserData, me: UserDto, req: HarnessTurnRequest, signal?: AbortSignal): Response {
  const pageId = req.target?.id ?? "";
  Pages.getPage(u, me, pageId);
  for (const [t, p] of pageTurns) if (p === pageId && OPEN.has(u.turns.find((x) => x.id === t)?.status ?? "")) fail(409, "CONFLICT", "Another request for this item is still running.");
  const input = (req.taskInput ?? {}) as Record<string, unknown>;
  const sectionId = str(input.sectionId);
  const made = req.task === "PAGE_SECTION" ? Pages.sectionText(me, pageId, sectionId) : null;
  const turn = newTurn(u, req.task);
  pageTurns.set(turn.id, pageId);
  save();
  return sse((emit) => releaseOnExit(u, turn, null, async () => {
    try {
      emit("turn", { turnId: turn.id, task: req.task, generation: "SERVER", userMessage: null, expiresAt: turn.expiresAt });
      await stage(emit, "BUILDING_PROMPT", 250, signal);
      turn.status = "GENERATING";
      emit("status", { stage: "GENERATING" });
      await sleep(made ? 350 : 1200, signal);
      const flag = flags.get(turn.id);
      if (made) {
        const pieces = made.text.match(/\S+\s*/g) ?? [made.text];
        const started = performance.now();
        for (let i = 0; i < pieces.length && !flag?.cancel; ) {
          const due = Math.min(pieces.length, Math.max(i + 1, Math.ceil(((performance.now() - started) * 2) / 60)));
          emit("token", { text: pieces.slice(i, due).join("") });
          i = due;
          await sleep(60, signal);
        }
      }
      if (flag?.cancel) {
        turn.status = "CANCELLED";
        save();
        return emit("cancelled", { turnId: turn.id });
      }
      await stage(emit, "CHECKING_OUTPUT", 250, signal);
      const data = made
        ? Pages.applySection(me, pageId, sectionId, str(input.groupId) || uid(), turn.id, made)
        : Pages.applyOutline(me, pageId);
      turn.status = "COMPLETED";
      save();
      const result: TurnResult = { turnId: turn.id, task: req.task, status: "COMPLETED", message: null, data, notice: null, guardAction: null };
      emit("done", result);
    } finally {
      pageTurns.delete(turn.id);
    }
  }), signal);
}

/** Ask Lumen turns (Pages stage 3): R2 lock, R3 group check, a refusal before the model runs, paced tokens, one proposal. */
function editTurn(u: UserData, me: UserDto, req: HarnessTurnRequest, signal?: AbortSignal): Response {
  const pageId = req.target?.id ?? "";
  Pages.getPage(u, me, pageId);
  for (const [t, p] of pageTurns) if (p === pageId && OPEN.has(u.turns.find((x) => x.id === t)?.status ?? "")) fail(409, "CONFLICT", "Another request for this item is still running.");
  const input = (req.taskInput ?? {}) as Record<string, unknown>;
  const groupId = str(input.groupId) || uid();
  Pages.checkGroup(me, pageId, groupId);
  const made = Pages.demoEdit(me, pageId, req.task, input);
  const turn = newTurn(u, req.task);
  pageTurns.set(turn.id, pageId);
  save();
  return sse((emit) => releaseOnExit(u, turn, null, async () => {
    try {
      emit("turn", { turnId: turn.id, task: req.task, generation: "SERVER", userMessage: null, expiresAt: turn.expiresAt });
      await stage(emit, "BUILDING_PROMPT", 250, signal);
      if (made.refusal !== undefined) {
        // Refused before the model runs: a blocked event with category page_limit, not a safety block.
        turn.status = "BLOCKED";
        save();
        return emit("blocked", { action: "BLOCK", message: null, refusal: made.refusal, categories: ["page_limit"] });
      }
      turn.status = "GENERATING";
      emit("status", { stage: "GENERATING" });
      await sleep(400, signal);
      const flag = flags.get(turn.id);
      const shown = made.title ? `${made.title}\n\n${made.text}` : made.text;
      const pieces = shown.match(/\S+\s*/g) ?? [shown];
      const started = performance.now();
      for (let i = 0; i < pieces.length && !flag?.cancel && !made.unchanged; ) {
        const due = Math.min(pieces.length, Math.max(i + 1, Math.ceil(((performance.now() - started) * 2) / 60)));
        emit("token", { text: pieces.slice(i, due).join("") });
        i = due;
        await sleep(60, signal);
      }
      if (flag?.cancel) {
        turn.status = "CANCELLED";
        save();
        return emit("cancelled", { turnId: turn.id });
      }
      await stage(emit, "CHECKING_OUTPUT", 250, signal);
      const data = Pages.applyEdit(me, pageId, made, { ...input, groupId }, turn.id);
      turn.status = "COMPLETED";
      save();
      const result: TurnResult = { turnId: turn.id, task: req.task, status: "COMPLETED", message: null, data, notice: null, guardAction: null };
      emit("done", result);
    } finally {
      pageTurns.delete(turn.id);
    }
  }), signal);
}

function messageTurn(u: UserData, req: HarnessTurnRequest, signal: AbortSignal | undefined, me: UserDto): Response {
  const chat = find(u.chats, req.chatId ?? "", "chat");
  const lock = chatLocks.get(chat.id);
  if (lock && OPEN.has(u.turns.find((t) => t.id === lock)?.status ?? "")) fail(409, "CONFLICT", "Another request for this item is still running.");
  const content = (req.content ?? "").trim();
  if (!req.regenerateOf && !req.answerOf && (content.length < 1 || content.length > 4000)) invalid({ content: "1–4000 characters" });

  let userMessage: MessageDto;
  let regenerate = false;
  if (req.regenerateOf) {
    const a = find(u.messages, req.regenerateOf, "message");
    userMessage = find(u.messages, a.parentId ?? "", "message");
    regenerate = true;
  } else if (req.answerOf) {
    userMessage = find(u.messages, req.answerOf, "message");
  } else {
    const parentId = req.editOf ? find(u.messages, req.editOf, "message").parentId : (req.parentId ?? chat.activeLeafId);
    userMessage = message(chat.id, parentId, "USER", content, meta("MESSAGE", { inputLanguage: C.isKhmer(content) ? "KM" : "EN", outputLanguage: req.outputLanguage ?? u.settings.outputLanguage }));
    u.messages.push(userMessage);
    chat.activeLeafId = userMessage.id;
    chat.lastMessagePreview = content.slice(0, 120);
    if (chat.titleSource === "DEFAULT") {
      chat.title = content.split(/\s+/).slice(0, 7).join(" ").slice(0, 80);
      chat.titleSource = "AUTO";
    }
    chat.updatedAt = now();
  }
  const turn = newTurn(u, "MESSAGE");
  const picked = u.providers.find((p) => p.id === req.providerId);
  if (picked) turnModels.set(turn.id, { providerKind: picked.kind, model: picked.model });
  chatLocks.set(chat.id, turn.id);
  save();

  const outputLanguage: OutputLanguage = req.outputLanguage ?? (C.isKhmer(userMessage.content) ? "KM" : u.settings.outputLanguage);
  const q = userMessage.content;

  return sse((emit) => releaseOnExit(u, turn, chat.id, () => runMessage(emit)), signal);

  async function runMessage(emit: Emit) {
    emit("turn", { turnId: turn.id, task: "MESSAGE", generation: "SERVER", userMessage, expiresAt: turn.expiresAt });
    await stage(emit, "CHECKING_INPUT", 250, signal);
    if (C.blocked(q)) {
      const m = message(chat.id, userMessage.id, "ASSISTANT", C.REFUSAL, meta("MESSAGE", { pipeline: "CHAT", ...who(turn), outputLanguage, guard: { action: "BLOCK", categories: ["violence_weapons"], profile: "STANDARD" } }), "BLOCKED");
      saveAnswer(u, chat, m, turn, "BLOCKED");
      return emit("blocked", { action: "BLOCK", message: m, refusal: C.REFUSAL, categories: ["violence_weapons"] });
    }
    if (C.isKhmer(q)) await stage(emit, "TRANSLATING_INPUT", 300, signal);
    await stage(emit, "ROUTING", 200, signal);

    if (chat.tab === "DOCS") return ragAnswer(u, chat, turn, userMessage, outputLanguage, emit, signal);
    // A writing request opens a page (CREATE); the page's own runner writes it.
    if (req.page?.mode !== "NEVER" && !regenerate && PAGE_REQUEST.test(q) && !C.isKhmer(q)) {
      const page = Pages.createWritingPage(u, me, chat.id, q);
      await stage(emit, "GENERATING", 300, signal);
      const m = message(chat.id, userMessage.id, "ASSISTANT", "I'm writing this as a page.", meta("MESSAGE", {
        pipeline: "CHAT", ...who(turn), outputLanguage: "EN", finishReason: "STOP", page: { pageId: page.id, action: "CREATE" }, ...rulesOffMeta(u),
      }));
      saveAnswer(u, chat, m, turn, "COMPLETED");
      const result: TurnResult = { turnId: turn.id, task: "MESSAGE", status: "COMPLETED", message: m, data: null, notice: null, guardAction: null };
      return emit("done", result);
    }
    const unit = C.convertUnit(q);
    if (unit) {
      // The UNIT tool (unit converter) answers directly, like the calculator, and never searches.
      const tools: ToolResultDto[] = [{ tool: "UNIT", input: unit.input, output: unit.output }];
      emit("tools", tools);
      const text = `**${unit.input} = ${unit.output}**\n\nThe app converted this exactly, so you can trust the number.`;
      return generate(u, chat, turn, userMessage, outputLanguage, { text }, emit, signal, { pipeline: "CHAT", tools });
    }
    const calc = C.calculate(q);
    // Mirrors the harness: with web search on, a question that plainly needs no search is answered directly.
    const noSearch = !!calc || /^\s*(?:hi|hello|hey|thanks|thank you|good (?:morning|afternoon|evening)|សួស្តី|អរគុណ)(?:\b|\s|[!.?]|$)/i.test(q);
    // The Rules panel switch `quality.web_search` decides on the server, as the harness does.
    const webRuleOff = (rulesOffMeta(u).rulesOff ?? []).includes("quality.web_search");
    if (req.webSearch && !webRuleOff && !noSearch) {
      const query = C.words(q).slice(0, 8).join(" ") || q.slice(0, 80);
      if (u.settings.askBeforeSearch) {
        turn.status = "AWAITING_APPROVAL";
        pendingApprovals.set(turn.id, { req, chatId: chat.id, userMessage, outputLanguage, query });
        save();
        return emit("approval", { turnId: turn.id, kind: "SEARCH_QUERY", content: query });
      }
      return webTurn(u, chat, turn, userMessage, outputLanguage, query, emit, signal);
    }

    if (calc) {
      emit("tools", [{ tool: "CALCULATOR", input: calc.input, output: calc.output }]);
      const text = `**${calc.input} = ${calc.output}**\n\nThe app calculated this exactly, so you can trust the number. Want me to show the steps?`;
      return generate(u, chat, turn, userMessage, outputLanguage, { text }, emit, signal, { pipeline: "CHAT", tools: [{ tool: "CALCULATOR", input: calc.input, output: calc.output }] });
    }
    const history = branch(u, userMessage.parentId).filter((m) => m.role === "USER").map((m) => m.content);
    const a = C.chatAnswer(q, history);
    const text = regenerate ? `Here is another way to explain it.\n\n${a.text}` : a.text;
    return generate(u, chat, turn, userMessage, outputLanguage, { text, km: a.km }, emit, signal, {
      pipeline: "CHAT",
      grounding: { level: "NOT_APPLICABLE", supportedRatio: 1, sentences: [], removedUrls: 0, removedCitations: 0, hasSpecificFacts: false },
      // The "check with web search" offer only while the Rules panel has web search off (it opens the panel).
      suggestions: webRuleOff ? [{ type: "VERIFY_WITH_WEB_SEARCH", label: "Check this with web search" }] : [],
    });
  }
}

/** A stream that ends without finishing (tab closed, network) cancels its turn and frees the chat lock. */
async function releaseOnExit(u: UserData, turn: TurnDto, chatId: string | null, run: () => Promise<void>) {
  try {
    await run();
  } finally {
    if (OPEN.has(turn.status) && turn.status !== "AWAITING_APPROVAL") {
      turn.status = "CANCELLED";
      if (chatId) chatLocks.delete(chatId);
      save();
    }
  }
}

on("POST", "/api/harness/turns/{id}/approval", ({ m, body, signal }, u) => {
  const p = pendingApprovals.get(m[1]);
  const turn = find(u.turns, m[1], "turn");
  if (!p || turn.status !== "AWAITING_APPROVAL") fail(409, "CONFLICT", "This search is no longer waiting for approval.");
  pendingApprovals.delete(m[1]);
  const query = body.decision === "EDIT" && str(body.content).trim() ? str(body.content).trim().slice(0, 200) : p!.query;
  turn.status = "PREPARING";
  const chat = find(u.chats, p!.chatId, "chat");
  chatLocks.set(chat.id, turn.id);
  return sse((emit) => releaseOnExit(u, turn, chat.id, () => webTurn(u, chat, turn, p!.userMessage, p!.outputLanguage, query, emit, signal)), signal);
});

async function stage(emit: Emit, s: string, ms: number, signal?: AbortSignal, detail?: string) {
  emit("status", detail ? { stage: s, detail } : { stage: s });
  await sleep(ms, signal);
}

async function webTurn(u: UserData, chat: ChatDto, turn: TurnDto, um: MessageDto, lang: OutputLanguage, query: string, emit: Emit, signal?: AbortSignal) {
  const w = C.webAnswer(query);
  // The same `status.web` events as the AI service (API_CONTRACT §5): search words, results, pages read in parallel.
  const results = [
    ...w.sources.slice(0, 7).map((s) => ({ title: s.title, domain: s.siteName.replace(/^www\./, "") })),
    { title: `${query.slice(0, 60)} – discussion thread`, domain: "forum.example.org" },
  ];
  const total = results.length;
  emit("status", { stage: "SEARCHING", detail: query, web: { query } });
  await sleep(900, signal);
  emit("status", { stage: "READING", web: { results } });
  await sleep(300, signal);
  // Pages 3 and 4 exist only when the answer has 4–5 sources; the forum page is always the last result.
  const page = (index: number, state: "OPENING" | "READ" | "SKIPPED") => {
    if (index !== total - 1 && index >= Math.min(7, w.sources.length)) return;
    emit("status", { stage: "READING", web: { page: { index, total, title: results[index].title, domain: results[index].domain, state } } });
  };
  // Two pages at a time, finishing out of order; the forum page is skipped (filtered, as the real reader may do).
  const forum = total - 1;
  page(0, "OPENING");
  page(1, "OPENING");
  await sleep(700, signal);
  page(1, "READ");
  page(2, "OPENING");
  await sleep(500, signal);
  page(0, "READ");
  page(forum, "OPENING");
  await sleep(400, signal);
  page(forum, "SKIPPED");
  page(3, "OPENING");
  await sleep(500, signal);
  page(2, "READ");
  page(4, "OPENING");
  await sleep(400, signal);
  page(4, "READ");
  await sleep(300, signal);
  page(3, "READ");
  await sleep(200, signal);
  const sources: SourceDto[] = w.sources.map((s, i) => ({ n: i + 1, kind: "WEB", title: s.title, url: s.url, siteName: s.siteName, snippet: s.snippet, publishedAt: s.publishedAt, score: 0.8 - i * 0.07 }));
  emit("sources", sources);
  await generate(u, chat, turn, um, lang, { text: w.text }, emit, signal, {
    pipeline: "WEB", sources,
    grounding: { level: "GROUNDED", supportedRatio: 1, sentences: citedSentences(w.text), removedUrls: 0, removedCitations: 0, hasSpecificFacts: false },
  });
}

/** Sentence reports like the AI service's (UTF-16 offsets into the text, the [n] each sentence cites). */
function citedSentences(text: string): SentenceReport[] {
  const out: SentenceReport[] = [];
  for (const m of text.matchAll(/[^\n.!?]+(?:[.!?]+|$)/gm)) {
    const cites = [...m[0].matchAll(/\[(\d+)\]/g)].map((c) => Number(c[1]));
    if (!cites.length) continue;
    const lead = m[0].length - m[0].trimStart().length;
    out.push({ index: out.length, start: m.index + lead, end: m.index + m[0].trimEnd().length, citations: cites, supported: true });
  }
  return out;
}

async function ragAnswer(u: UserData, chat: ChatDto, turn: TurnDto, um: MessageDto, lang: OutputLanguage, emit: Emit, signal?: AbortSignal) {
  await stage(emit, "RETRIEVING", 600, signal);
  const docs = u.documents.filter((d) => chat.documentIds.includes(d.id) && d.status === "READY");
  const pool = docs.flatMap((d) => d.chunks.map((c) => ({ ...c, doc: d })));
  const hits = C.retrieve(um.content, pool, 4);
  if (hits.length === 0) {
    const m = message(chat.id, um.id, "ASSISTANT", C.ABSTAIN_DOCS, meta("MESSAGE", { pipeline: "RAG", ...who(turn), outputLanguage: lang, grounding: { level: "ABSTAINED", supportedRatio: 0, sentences: [], removedUrls: 0, removedCitations: 0, hasSpecificFacts: false }, suggestions: [{ type: "UPLOAD_DOCUMENT", label: "Upload another document" }] }), "ABSTAINED");
    saveAnswer(u, chat, m, turn, "ABSTAINED");
    return emit("abstained", { message: m });
  }
  const sources: SourceDto[] = hits.map((h, i) => ({
    n: i + 1, kind: "DOC", title: h.doc.filename, documentId: h.doc.id, chunkId: h.id, page: h.page ?? undefined,
    snippet: h.text.slice(0, 300), score: 0.75 - i * 0.05,
  }));
  emit("sources", sources);
  const text = C.ragAnswer(um.content, hits);
  await generate(u, chat, turn, um, lang, { text }, emit, signal, {
    pipeline: "RAG", sources,
    grounding: { level: "GROUNDED", supportedRatio: 1, sentences: citedLines(text), removedUrls: 0, removedCitations: 0, hasSpecificFacts: false },
  });
}

/** Sentence reports as the grounding verifier sends them: each cited line with its `[n]` numbers (supported). */
function citedLines(text: string) {
  const out: { index: number; start: number; end: number; citations: number[]; supported: boolean }[] = [];
  for (const m of text.matchAll(/[^\n]+/g)) {
    const citations = [...m[0].matchAll(/\[(\d+)\]/g)].map((x) => Number(x[1]));
    if (citations.length) out.push({ index: out.length, start: m.index, end: m.index + m[0].length, citations, supported: true });
  }
  return out;
}

/** Streams the answer word by word, honours Stop (partial answer saved as STOPPED), then saves and sends `done`. */
async function generate(u: UserData, chat: ChatDto, turn: TurnDto, um: MessageDto, lang: OutputLanguage, a: { text: string; km?: string }, emit: Emit, signal: AbortSignal | undefined, extra: Partial<MessageMeta>) {
  turn.status = "GENERATING";
  // Like Ollama, one host model is kept loaded: another one is loaded first (TurnStage LOADING_MODEL, detail = name).
  const picked = turnModels.get(turn.id) ?? { providerKind: "HOST" as const, model: "lumen-demo" };
  if (picked.providerKind === "HOST" && loadedHostModel !== picked.model) {
    if (loadedHostModel !== null) await stage(emit, "LOADING_MODEL", 1600, signal, picked.model);
    loadedHostModel = picked.model;
  }
  emit("status", { stage: "GENERATING" });
  await sleep(350, signal);
  const pieces = a.text.match(/\S+\s*/g) ?? [a.text];
  const started = performance.now();
  let shown = "";
  const flag = flags.get(turn.id);
  // Paced by the clock (~70 words/s): a background tab, where timers run slowly, sends what is due in one go.
  for (let i = 0; i < pieces.length; ) {
    if (flag?.cancel) break;
    const due = Math.min(pieces.length, Math.max(i + 2, Math.ceil(((performance.now() - started) * 2) / 28)));
    const t = pieces.slice(i, due).join("");
    i = due;
    shown += t;
    emit("token", { text: t });
    await sleep(28, signal);
  }
  const stopped = !!flag?.cancel;
  if (stopped && !shown.trim()) {
    turn.status = "CANCELLED";
    chatLocks.delete(chat.id);
    save();
    return emit("cancelled", { turnId: turn.id });
  }
  await stage(emit, "CHECKING_OUTPUT", 300, signal);
  if (extra.sources?.length) await stage(emit, "VERIFYING_SOURCES", 250, signal);
  const en = stopped ? shown.trim() : a.text;
  const m = message(chat.id, um.id, "ASSISTANT", en, meta("MESSAGE", {
    ...who(turn), outputLanguage: lang, finishReason: stopped ? "ABORTED" : "STOP",
    stats: { ttftMs: 350, tokensPerSec: 38, outputTokens: pieces.length, promptTokens: 640, totalMs: Math.round(performance.now() - started) + 900 },
    ...extra, ...rulesOffMeta(u),
    // Custom instructions (MessageMeta.customInstructions): absent when none are set, like the real backend.
    ...(u.settings.aboutMe || u.settings.howToAnswer
      ? { customInstructions: (u as { rulesDisabled?: string[] }).rulesDisabled?.includes("quality.custom_instructions")
          ? { used: false, reason: "SWITCHED_OFF" }
          : { used: true, reason: "USED", removed: 0 } }
      : {}),
  }), stopped ? "STOPPED" : "COMPLETE");
  if (lang !== "EN") {
    await stage(emit, "TRANSLATING_OUTPUT", 400, signal);
    const km = a.km ?? `**ចម្លើយគំរូ (Demo)៖** នៅក្នុងកម្មវិធីពិត ចម្លើយនេះត្រូវបានបកប្រែជាភាសាខ្មែរ។\n\n${en}`;
    if (lang === "KM") {
      m.originalContent = en;
      m.content = km;
    } else m.translations = { KM: km };
  }
  saveAnswer(u, chat, m, turn, "COMPLETED");
  const result: TurnResult = { turnId: turn.id, task: "MESSAGE", status: "COMPLETED", message: m, data: null, notice: null, guardAction: null };
  emit("done", result);
}

function saveAnswer(u: UserData, chat: ChatDto, m: MessageDto, turn: TurnDto, status: TurnDto["status"]) {
  u.messages.push(m);
  chat.activeLeafId = m.id;
  chat.lastMessagePreview = m.content.slice(0, 120);
  chat.updatedAt = now();
  turn.status = status;
  turn.resultMessageId = m.id;
  chatLocks.delete(chat.id);
  save();
}

/** Every non-MESSAGE task: a short "thinking" pause, then `done` with the task's data. */
function taskTurn(u: UserData, req: HarnessTurnRequest, signal?: AbortSignal): Response {
  const id = req.target?.id ?? "";
  const input = (req.taskInput ?? {}) as Record<string, unknown>;
  // Validate up front so a wrong state is a normal JSON error, like the backend.
  let apply: () => unknown;
  switch (req.task) {
    case "TITLE": {
      const chat = find(u.chats, id, "chat");
      apply = () => {
        const first = u.messages.find((x) => x.chatId === chat.id && x.role === "USER");
        const t = first ? C.chatAnswer(first.content, []).title : null;
        if (t && chat.titleSource !== "USER") {
          chat.title = t.slice(0, 80);
          chat.titleSource = "AI";
        }
        return { title: chat.titleSource === "AI" ? chat.title : null };
      };
      break;
    }
    case "IMAGE_CLARIFY": {
      find(u.imageSessions, id, "imageSession");
      const request = str(input.request);
      if (C.blocked(request)) fail(400, "GUARD_BLOCKED", C.REFUSAL);
      apply = () => ({ questions: C.clarifyQuestions(request) });
      break;
    }
    case "IMAGE_PROMPT": {
      find(u.imageSessions, id, "imageSession");
      const request = str(input.request);
      if (C.blocked(request)) fail(400, "GUARD_BLOCKED", C.REFUSAL);
      apply = () => ({
        prompt: C.imagePrompt(request, (input.answers ?? {}) as Record<string, string>, typeof input.style === "string" ? input.style : undefined),
        originalPrompt: request,
        originalPromptEnglish: request,
      });
      break;
    }
    case "LEARN_QUESTION": {
      const p = find(u.paths, id, "learningPath");
      if (p.state !== "INTERVIEWING") fail(409, "CONFLICT", "The interview is finished.");
      apply = () => {
        const next = C.INTERVIEW[p.interview.length];
        if (next) {
          const item: InterviewItem = { ...next, answer: null };
          p.interview.push(item);
          p.nextAction = "NONE";
        } else {
          p.state = "PLANNING";
          p.nextAction = "PLAN";
        }
        touch(p);
        return pathDto(p);
      };
      break;
    }
    case "LEARN_PLAN": {
      const p = find(u.paths, id, "learningPath");
      if (p.state !== "PLANNING") fail(409, "CONFLICT", "The plan can't be made now.");
      apply = () => {
        p.plan = C.plan(p.goal);
        p.state = "AWAITING_APPROVAL";
        p.nextAction = "APPROVE";
        touch(p);
        return pathDto(p);
      };
      break;
    }
    case "LEARN_STEP": {
      const { p, s } = stepOwner(u, id);
      if (s.status === "LOCKED") fail(409, "CONFLICT", "This step is locked.");
      apply = () => {
        s.content = C.lesson(s.title, s.summary, s.objectives, p.goal);
        s.contentStatus = "READY";
        touch(p);
        return s;
      };
      break;
    }
    case "QUIZ": {
      const { s } = stepOwner(u, id);
      if (s.contentStatus !== "READY") fail(409, "CONFLICT", "Read the lesson first.");
      apply = () => {
        const count = [3, 4, 5].includes(Number(input.count)) ? Number(input.count) : 5;
        const qs = C.quiz(s.title).slice(0, count);
        const quiz = {
          id: uid(), stepId: s.id, createdAt: now(),
          questions: qs.map((q, i) => ({ index: i, question: q.question, options: q.options })),
          correct: qs.map((q) => q.correct), explanations: qs.map((q) => q.explanation),
          evidence: qs.map(() => `From the lesson "${s.title}".`),
        };
        u.quizzes.push(quiz);
        return { id: quiz.id, stepId: quiz.stepId, questions: quiz.questions, createdAt: quiz.createdAt };
      };
      break;
    }
    case "EVAL_CASE": {
      const r = find(u.evalRuns, id, "evalRun");
      if (r.status !== "RUNNING") fail(409, "CONFLICT", "This test is not running.");
      const caseId = str(input.caseId);
      if (!r.caseIds.includes(caseId)) invalid({ caseId: "Unknown case" });
      apply = () => gradeCase(r, caseId);
      break;
    }
    default:
      return fail(400, "VALIDATION_ERROR", "Unknown task.");
  }
  const turn = newTurn(u, req.task);
  save();
  return sse((emit) => releaseOnExit(u, turn, null, async () => {
    emit("turn", { turnId: turn.id, task: req.task, generation: "SERVER", userMessage: null, expiresAt: turn.expiresAt });
    await stage(emit, "BUILDING_PROMPT", 250, signal);
    await stage(emit, "GENERATING", req.task === "EVAL_CASE" ? 350 : 900, signal);
    if (flags.get(turn.id)?.cancel) {
      turn.status = "CANCELLED";
      save();
      return emit("cancelled", { turnId: turn.id });
    }
    await stage(emit, "CHECKING_OUTPUT", 250, signal);
    const data = apply();
    turn.status = "COMPLETED";
    save();
    const result: TurnResult = { turnId: turn.id, task: req.task, status: "COMPLETED", message: null, data, notice: null, guardAction: null };
    emit("done", result);
  }), signal);
}

on("POST", "/api/harness/turns/{id}/cancel", ({ m }, u) => {
  const t = find(u.turns, m[1], "turn");
  if (!OPEN.has(t.status)) fail(409, "TURN_ALREADY_COMPLETED", "This turn has already finished.", { status: t.status });
  const f = flags.get(t.id);
  if (f) f.cancel = true;
  if (t.status === "AWAITING_APPROVAL" || t.status === "PREPARING") {
    t.status = "CANCELLED";
    pendingApprovals.delete(t.id);
    for (const [chatId, turnId] of chatLocks) if (turnId === t.id) chatLocks.delete(chatId);
    save();
    return json({ turnId: t.id, status: "CANCELLED" });
  }
  return json({ turnId: t.id, status: "FINALIZING" });
});
on("GET", "/api/harness/turns/{id}", ({ m }, u) => json(find(u.turns, m[1], "turn")));
on("POST", "/api/harness/turns/{id}/complete", () => fail(409, "TURN_NOT_READY", "Demo models answer on the server.", { status: "GENERATING" }));

on("GET", "/api/admin/.*", () => fail(403, "FORBIDDEN", "You are not allowed to do this."));

// ---- startup repair + entry point ------------------------------------------------------------------------------------

let repaired = false;
/** After a page reload no timers are running: finish jobs that were in progress and close open turns. */
function repair() {
  if (repaired) return;
  repaired = true;
  for (const u of Object.values(db.state.data)) {
    for (const d of u.documents) {
      if (d.status === "PARSING" || d.status === "EMBEDDING" || d.status === "UPLOADED") {
        const job = u.jobs.find((j) => (j.result as { documentId?: string } | null)?.documentId === d.id);
        finishIngest(d, job ?? { id: "", type: "INGEST", status: "RUNNING", progress: 0, stage: null, result: null, error: null, createdAt: now(), updatedAt: now() });
      }
    }
    for (const j of u.jobs) {
      if (j.status === "RUNNING" || j.status === "QUEUED") {
        j.status = "FAILED";
        j.error = "The page was reloaded before this finished. Please try again.";
      }
    }
    for (const t of u.turns) if (OPEN.has(t.status)) t.status = "CANCELLED";
  }
  save();
}

export async function demoFetch(path: string, init: RequestInit = {}): Promise<Response> {
  repair();
  const url = new URL(path, location.origin);
  const method = (init.method ?? "GET").toUpperCase();
  let body: Record<string, unknown> = {};
  let form: FormData | null = null;
  if (init.body instanceof FormData) form = init.body;
  else if (typeof init.body === "string" && init.body) {
    try {
      body = JSON.parse(init.body) as Record<string, unknown>;
    } catch {
      return errorResponse(new DemoHttpError(400, "VALIDATION_ERROR", "The request is not valid."), url.pathname);
    }
  }
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = url.pathname.match(r.re);
    if (!m) continue;
    const ctx: Ctx = { m, q: url.searchParams, body, form, signal: init.signal ?? undefined, path: url.pathname };
    try {
      if (!(init.headers && new Headers(init.headers).get("Accept") === "text/event-stream")) await sleep(80 + Math.random() * 120, init.signal ?? undefined);
      if (!r.auth) return await (r.h as PublicHandler)(ctx);
      const a = db.me();
      if (!a) throw new DemoHttpError(401, "UNAUTHENTICATED", "Please log in.");
      return await (r.h as Handler)(ctx, db.data(a.user.id), a.user);
    } catch (e) {
      if (e instanceof DemoHttpError) return errorResponse(e, url.pathname);
      throw e;
    }
  }
  return errorResponse(new DemoHttpError(404, "NOT_FOUND", "Not found.", { resource: "path" }), url.pathname);
}

/** Wipes every demo account and its data from this browser. */
export function resetDemo() {
  db.reset();
  Pages.clearDemoPages();
  setHint(false);
}
