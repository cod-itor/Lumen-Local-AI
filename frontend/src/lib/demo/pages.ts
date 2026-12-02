import type {
  CreatePageRequest,
  PageDto,
  PageLimits,
  PageAnchor,
  PageOp,
  PageProposalDto,
  PageSaveResult,
  PageTone,
  PageWriting,
  PageSummaryDto,
  PageTitleSource,
  PageVersionDto,
  PageVersionReason,
  PageVersionSummaryDto,
  SavePageRequest,
  UserDto,
} from "@/types/api";
import type { UserData } from "./db";
import { now, uid } from "./db";
import { fail, json } from "./http";

/**
 * The demo's Pages (API_CONTRACT §6.13, stage 1 endpoints). Pages live in their own localStorage key per account,
 * never in the shared demo object, with small caps: 20 pages, 100 KB per page, 5 versions, and 1 MB of page text in
 * all (pages and versions together). The total is checked before anything is written, and a write the browser
 * refuses changes nothing in memory either, so the stored object is never half-written.
 */

const MAX_PAGES = 20;
const MAX_BYTES = 100 * 1024;
const MAX_VERSIONS = 5;
const MAX_TOTAL = 1024 * 1024;
const AUTO_EVERY_MS = 10 * 60 * 1000;
const PREFIX = "lumen-demo-pages-v1:";

type DemoVersion = PageVersionDto;
type DemoPage = Omit<PageDto, "proposals" | "limits" | "chatTitle" | "pendingProposals" | "writingProgress" | "aiBusy" | "documentCopy"> & {
  /** The page's copy in Documents and the page revision it was made from. */
  documentCopy?: { documentId: string; revision: number } | null;
  versions: DemoVersion[];
  /** Stage 2: AI results waiting to be inserted (PENDING / STALE kept; resolved ones dropped). */
  proposals?: PageProposalDto[];
};
type Store = { v: 1; pages: DemoPage[] };

const enc = new TextEncoder();
const bytes = (s: string) => enc.encode(s).length;
const cache = new Map<string, Store>();
// Another tab wrote the pages: read them again on the next request (two tabs share one demo account).
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === null) cache.clear();
    else if (e.key.startsWith(PREFIX)) cache.delete(e.key.slice(PREFIX.length));
  });
}

function read(userId: string): Store {
  const hit = cache.get(userId);
  if (hit) return hit;
  let store: Store = { v: 1, pages: [] };
  try {
    const raw = window.localStorage.getItem(PREFIX + userId);
    const parsed = raw ? (JSON.parse(raw) as Store) : null;
    if (parsed?.v === 1 && Array.isArray(parsed.pages)) store = parsed;
  } catch {
    // unreadable: start empty (the key is replaced on the next successful write)
  }
  cache.set(userId, store);
  return store;
}

const totalBytes = (s: Store) => s.pages.reduce((n, p) => n + p.contentBytes + p.versions.reduce((m, v) => m + v.contentBytes, 0), 0);

const storageFull = () =>
  fail(429, "QUOTA_EXCEEDED", "Demo storage is full. Delete a page.", { quota: "pageStorage", limit: MAX_TOTAL, demo: true });

/**
 * Writes a changed copy. Over the 1 MB total: the oldest AUTO versions go first (save rule 5), then 429. A browser
 * that refuses the write (quota, private mode) is a 429 too, and the old state stays.
 */
function commit(userId: string, next: Store) {
  while (totalBytes(next) > MAX_TOTAL) {
    const autos = next.pages
      .flatMap((p) => p.versions.filter((v) => v.reason === "AUTO").map((v) => ({ p, v })))
      .sort((a, b) => a.v.createdAt.localeCompare(b.v.createdAt));
    if (autos.length === 0) storageFull();
    const { p, v } = autos[0];
    p.versions = p.versions.filter((x) => x.id !== v.id);
  }
  try {
    window.localStorage.setItem(PREFIX + userId, JSON.stringify(next));
  } catch {
    storageFull();
  }
  cache.set(userId, next);
}

const clone = (s: Store): Store => structuredClone(s);

function summary(u: UserData, p: DemoPage): PageSummaryDto {
  return {
    id: p.id,
    title: p.title,
    titleSource: p.titleSource,
    origin: p.origin,
    chatId: p.chatId,
    chatTitle: p.chatId ? (u.chats.find((c) => c.id === p.chatId)?.title ?? null) : null,
    sourceDocumentId: p.sourceDocumentId,
    sourceMessageId: p.sourceMessageId,
    sourceFilename: p.sourceFilename,
    revision: p.revision,
    contentBytes: p.contentBytes,
    wordCount: p.wordCount,
    pendingProposals: (p.proposals ?? []).filter((x) => x.status === "PENDING").length,
    writingProgress: p.writing && p.writing.items.length
      ? { ready: p.writing.items.filter((i) => i.status === "READY").length, total: p.writing.items.filter((i) => i.status !== "SKIPPED").length }
      : null,
    aiBusy: false,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    documentCopy:
      p.documentCopy && u.documents.some((d) => d.id === p.documentCopy!.documentId)
        ? { ...p.documentCopy, upToDate: p.documentCopy.revision === p.revision }
        : null,
  };
}

function dto(u: UserData, p: DemoPage): PageDto {
  return {
    ...summary(u, p),
    content: p.content,
    sources: p.sources,
    writing: p.writing ?? null,
    proposals: (p.proposals ?? []).filter((x) => x.status === "PENDING" || x.status === "STALE"),
    limits: { maxContentBytes: MAX_BYTES, maxVersions: MAX_VERSIONS, maxPendingProposals: 12 },
  };
}

const versionSummary = (v: DemoVersion): PageVersionSummaryDto => {
  const { content: _content, ...rest } = v;
  void _content;
  return rest;
};

function findPage(s: Store, id: string): DemoPage {
  return s.pages.find((p) => p.id === id) ?? fail(404, "NOT_FOUND", "Not found.", { resource: "page" });
}

function checkContent(content: string) {
  if (content.includes("\u0000")) fail(400, "VALIDATION_ERROR", "The request is not valid.", { fields: { content: "no NUL characters" } });
  const b = bytes(content);
  if (b > MAX_BYTES) fail(413, "PAYLOAD_TOO_LARGE", "This page is too big.", { maxBytes: MAX_BYTES, bytes: b });
}

function cleanTitle(raw: unknown): string {
  const t = typeof raw === "string" ? raw.trim() : "";
  if (!t || t.length > 200) fail(400, "VALIDATION_ERROR", "The request is not valid.", { fields: { title: "1–200 characters" } });
  return t;
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** Keeps at most MAX_VERSIONS: the oldest AUTO first, then the oldest non-MANUAL, then the oldest. */
function trimVersions(p: DemoPage) {
  while (p.versions.length > MAX_VERSIONS) {
    const byAge = [...p.versions].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const victim = byAge.find((v) => v.reason === "AUTO") ?? byAge.find((v) => v.reason !== "MANUAL") ?? byAge[0];
    p.versions = p.versions.filter((v) => v.id !== victim.id);
  }
}

function addVersion(p: DemoPage, reason: PageVersionReason, label: string | null = null, title = p.title, content = p.content): DemoVersion {
  const v: DemoVersion = {
    id: uid(),
    pageId: p.id,
    revision: p.revision,
    title,
    content,
    contentBytes: bytes(content),
    reason,
    label,
    createdAt: now(),
  };
  p.versions.push(v);
  trimVersions(p);
  return v;
}

// ---- handlers (registered by server.ts) ----------------------------------------------------------------------------

type Q = URLSearchParams;
type Body = Record<string, unknown>;

export function listPages(u: UserData, me: UserDto, q: Q) {
  const text = (q.get("q") ?? "").trim().toLowerCase();
  const chatId = q.get("chatId");
  const origins = (q.get("origin") ?? "").split(",").filter(Boolean);
  const all = read(me.id)
    .pages.filter((p) => (!text || p.title.toLowerCase().includes(text)) && (!chatId || p.chatId === chatId) && (!origins.length || origins.includes(p.origin)))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((p) => summary(u, p));
  const size = Math.min(100, Math.max(1, Number(q.get("size") ?? 30) || 30));
  const page = Math.max(0, Number(q.get("page") ?? 0) || 0);
  return json({
    items: all.slice(page * size, page * size + size),
    page,
    size,
    totalItems: all.length,
    totalPages: Math.max(1, Math.ceil(all.length / size)),
  });
}

export function createPage(u: UserData, me: UserDto, body: Body) {
  const req = body as CreatePageRequest;
  const next = clone(read(me.id));
  if (next.pages.length >= MAX_PAGES) fail(429, "QUOTA_EXCEEDED", "You have the most pages this account can keep.", { quota: "pages", limit: MAX_PAGES });
  const at = now();
  let title = "Untitled";
  let titleSource: PageTitleSource = "DEFAULT";
  let content = typeof req.content === "string" ? req.content : "";
  let origin: DemoPage["origin"] = "BLANK";
  let sourceDocumentId: string | null = null;
  let sourceFilename: string | null = null;
  if (req.copyOf) {
    const src = findPage(next, req.copyOf);
    title = `${src.title} (copy)`.slice(0, 200);
    titleSource = "USER";
    content = src.content;
    origin = "COPY";
  } else if (req.title !== undefined) {
    title = cleanTitle(req.title);
    titleSource = "USER";
  }
  if (!req.copyOf && typeof req.translationOf === "string") {
    findPage(next, req.translationOf);
    origin = "TRANSLATION";
  } else if (!req.copyOf && typeof req.sourceDocumentId === "string") {
    const d = u.documents.find((x) => x.id === req.sourceDocumentId) ?? fail(404, "NOT_FOUND", "Not found.", { resource: "document" });
    if (/\.pdf$/i.test(d.filename)) fail(415, "UNSUPPORTED_MEDIA_TYPE", "A PDF can't be opened as a page. Open a Word, text or Markdown file.");
    origin = "IMPORT";
    sourceDocumentId = d.id;
    sourceFilename = d.filename;
  } else if (!req.copyOf && typeof req.sourceMessageId === "string") origin = "MESSAGE";
  checkContent(content);
  const p: DemoPage = {
    id: uid(),
    title,
    titleSource,
    origin,
    chatId: typeof req.chatId === "string" ? req.chatId : null,
    sourceDocumentId,
    sourceMessageId: typeof req.sourceMessageId === "string" ? req.sourceMessageId : null,
    sourceFilename,
    revision: 0,
    content,
    contentBytes: bytes(content),
    wordCount: typeof req.wordCount === "number" ? req.wordCount : words(content),
    sources: [],
    writing: null,
    createdAt: at,
    updatedAt: at,
    versions: [],
  };
  if (origin === "IMPORT") addVersion(p, "IMPORT");
  next.pages.push(p);
  commit(me.id, next);
  return json(dto(u, p), 201);
}

export function getPage(u: UserData, me: UserDto, id: string) {
  return json(dto(u, findPage(read(me.id), id)));
}

export function savePage(_u: UserData, me: UserDto, id: string, body: Body) {
  const req = body as SavePageRequest;
  const next = clone(read(me.id));
  const p = findPage(next, id);
  const changesText = req.title !== undefined || req.content !== undefined;
  let historyFull = false;
  let versionCreated = false;
  if (changesText) {
    if (typeof req.expectedRevision !== "number") fail(400, "VALIDATION_ERROR", "The request is not valid.", { fields: { expectedRevision: "required" } });
    if (req.force === true) {
      addVersion(p, "CONFLICT");
      versionCreated = true;
    } else if (req.expectedRevision !== p.revision) {
      fail(409, "CONFLICT", "This page was changed somewhere else.", { currentState: "STALE", currentRevision: p.revision, updatedAt: p.updatedAt });
    }
  }
  const title = req.title !== undefined ? cleanTitle(req.title) : p.title;
  const content = req.content !== undefined ? req.content : p.content;
  if (req.content !== undefined) checkContent(content);
  // Rule 3: proposal outcomes (ACCEPTED needs the content in the same request).
  const resolve = (req as { resolve?: { id: string; outcome: PageProposalDto["status"] }[] }).resolve ?? [];
  for (const r of resolve) {
    const prop = (p.proposals ?? []).find((x) => x.id === r.id) ?? fail(404, "NOT_FOUND", "Not found.", { resource: "proposal" });
    if (r.outcome === "ACCEPTED" && req.content === undefined) fail(400, "VALIDATION_ERROR", "The request is not valid.", { fields: { content: "required" } });
    prop.status = r.outcome;
    prop.resolvedAt = now();
  }
  p.proposals = (p.proposals ?? []).filter((x) => x.status === "PENDING" || x.status === "STALE");
  const changed = title !== p.title || content !== p.content;
  if (changed) {
    if (content !== p.content) {
      const newest = p.versions.reduce((t, v) => (v.createdAt > t ? v.createdAt : t), p.createdAt);
      if (Date.now() - Date.parse(newest) >= AUTO_EVERY_MS && !p.versions.some((v) => v.revision === p.revision)) {
        addVersion(p, "AUTO");
        versionCreated = true;
      }
    }
    if (title !== p.title) p.titleSource = req.titleSource ?? "USER";
    p.title = title;
    p.content = content;
    p.contentBytes = bytes(content);
    if (typeof req.wordCount === "number") p.wordCount = req.wordCount;
    p.revision += 1;
    p.updatedAt = now();
  }
  try {
    commit(me.id, next);
  } catch (e) {
    // Rule 6: a save never fails because of a version. Without the new AUTO version, try once more.
    if (!versionCreated) throw e;
    p.versions = p.versions.filter((v) => v.reason !== "AUTO" || v.revision !== p.revision - 1);
    versionCreated = false;
    historyFull = true;
    commit(me.id, next);
  }
  const result: PageSaveResult = { id: p.id, revision: p.revision, contentBytes: p.contentBytes, updatedAt: p.updatedAt, versionCreated, historyFull };
  return json(result);
}

export function deletePage(_u: UserData, me: UserDto, id: string, q: Q) {
  const next = clone(read(me.id));
  const p = findPage(next, id);
  const expected = q.get("expectedRevision");
  if (expected !== null && Number(expected) !== p.revision) {
    fail(409, "CONFLICT", "This page was changed somewhere else.", { currentState: "STALE", currentRevision: p.revision, updatedAt: p.updatedAt });
  }
  next.pages = next.pages.filter((x) => x.id !== id);
  commit(me.id, next);
  return json(null, 204);
}

export function createVersion(_u: UserData, me: UserDto, id: string, body: Body) {
  const next = clone(read(me.id));
  const p = findPage(next, id);
  const label = typeof body.label === "string" ? body.label.trim().slice(0, 80) || null : null;
  if (typeof body.content === "string") {
    // The caller's copy (a conflict): stored as CONFLICT, the page itself unchanged.
    checkContent(body.content);
    const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 200) : p.title;
    const v = addVersion(p, "CONFLICT", label, title, body.content);
    commit(me.id, next);
    return json(versionSummary(v), 201);
  }
  const existing = p.versions.find((v) => v.revision === p.revision);
  if (existing) return json(versionSummary(existing), 200);
  const reason: PageVersionReason = body.reason === "AI_WRITE" ? "AI_WRITE" : "MANUAL";
  const v = addVersion(p, reason, label);
  commit(me.id, next);
  return json(versionSummary(v), 201);
}

export function listVersions(_u: UserData, me: UserDto, id: string) {
  const p = findPage(read(me.id), id);
  const items = [...p.versions].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(versionSummary);
  return json({ items, page: 0, size: 30, totalItems: items.length, totalPages: 1 });
}

export function getVersion(_u: UserData, me: UserDto, id: string, versionId: string) {
  const p = findPage(read(me.id), id);
  return json(p.versions.find((v) => v.id === versionId) ?? fail(404, "NOT_FOUND", "Not found.", { resource: "version" }));
}

/** Restore (§6.13): the current text is kept as BEFORE_RESTORE, the version's title and text replace it, pending suggestions go STALE. */
export function restoreVersion(u: UserData, me: UserDto, id: string, versionId: string, body: Body) {
  const next = clone(read(me.id));
  const p = findPage(next, id);
  const v = p.versions.find((x) => x.id === versionId) ?? fail(404, "NOT_FOUND", "Not found.", { resource: "version" });
  if (typeof body.expectedRevision === "number" && body.expectedRevision !== p.revision) fail(409, "CONFLICT", "The page changed.", { currentState: "STALE" });
  addVersion(p, "BEFORE_RESTORE");
  p.title = v.title;
  p.content = v.content;
  p.contentBytes = bytes(v.content);
  p.wordCount = words(v.content);
  p.revision += 1;
  p.updatedAt = now();
  (p.proposals ?? []).forEach((x) => {
    if (x.status === "PENDING") x.status = "STALE";
  });
  commit(me.id, next);
  return json(dto(u, p));
}

/** Export: Markdown only in the demo (Word needs the AI service: 503, as when it is down). */
export function exportPage(_u: UserData, me: UserDto, id: string, q: Q) {
  const p = findPage(read(me.id), id);
  const format = q.get("format") ?? "md";
  if (format === "docx") fail(503, "AI_SERVICE_UNAVAILABLE", "Word files are not available in the demo.");
  if (format !== "md") fail(400, "VALIDATION_ERROR", "The request is not valid.", { fields: { format: "md or docx" } });
  const text = /^#\s/.test(p.content.trimStart()) ? p.content : `# ${p.title}\n\n${p.content}`;
  const name = `${p.title.replace(/[\\/:*?"<>|]+/g, " ").trim() || "page"}.md`;
  return new Response(text, {
    status: 200,
    headers: {
      "Content-Type": "text/markdown;charset=UTF-8",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    },
  });
}

export function pageLimits() {
  const limits: PageLimits = {
    maxContentBytes: MAX_BYTES, maxPages: MAX_PAGES, maxVersions: MAX_VERSIONS, maxPendingProposals: 12,
    // Stage 3: what the demo's Ask Lumen accepts (the demo "model" is not Khmer-native, like llama3.2).
    ai: { maxSections: 8, sectionWords: 350, partChars: { EN: 2400, KM: 1200 }, maxParts: 12, beforeChars: 2000, khmerEdits: false },
  };
  return json(limits);
}

/** Removes the stored pages of one account (account deleted) or of every account (demo reset). */
export function clearDemoPages(userId?: string) {
  try {
    if (userId) {
      window.localStorage.removeItem(PREFIX + userId);
      cache.delete(userId);
      return;
    }
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const k = window.localStorage.key(i);
      if (k?.startsWith(PREFIX)) window.localStorage.removeItem(k);
    }
  } catch {
    // storage blocked: nothing stored
  }
  cache.clear();
}

// ---- stage 2: Lumen writing a page (demo) ---------------------------------------------------------------------------

const DEMO_SECTIONS = (topic: string) => [
  { title: "Introduction", brief: `What ${topic} is and why it matters.` },
  { title: "Background", brief: `How ${topic} came to be where it is today.` },
  { title: "Main points", brief: `The most important facts about ${topic}.` },
  { title: "Challenges", brief: `What makes ${topic} hard.` },
  { title: "Conclusion", brief: "What the reader should remember." },
];

/** The words of a "write a … about X" request after "about"/"on" (the demo's plan topic). */
export function demoTopic(request: string): string {
  const m = request.match(/\b(?:about|on|of)\s+(.+?)[.?!]*$/i);
  const t = (m?.[1] ?? request).replace(/\s+for\s+(?:my|a|the)\s+.*$/i, "").trim();
  return (t.charAt(0).toUpperCase() + t.slice(1)).slice(0, 80) || "Untitled";
}

/** A chat request opened a page (CREATE): origin CHAT, title = topic, writing with an empty outline. */
export function createWritingPage(u: UserData, me: UserDto, chatId: string, request: string): PageDto {
  const next = clone(read(me.id));
  if (next.pages.length >= MAX_PAGES) fail(429, "QUOTA_EXCEEDED", "You have the most pages this account can keep.", { quota: "pages", limit: MAX_PAGES });
  const at = now();
  const topic = demoTopic(request);
  const p: DemoPage = {
    id: uid(),
    title: topic,
    titleSource: "DEFAULT",
    origin: "CHAT",
    chatId,
    sourceDocumentId: null,
    sourceMessageId: null,
    sourceFilename: null,
    revision: 0,
    content: "",
    contentBytes: 0,
    wordCount: 0,
    sources: [],
    writing: writingFor(request, topic, at),
    createdAt: at,
    updatedAt: at,
    versions: [],
    proposals: [],
  };
  next.pages.push(p);
  commit(me.id, next);
  return dto(u, p);
}

function writingFor(request: string, topic: string, at: string): PageWriting {
  return {
    request,
    plan: {
      kind: "REPORT",
      single: false,
      length: "NORMAL",
      sections: { min: 3, max: 6 },
      topic,
      requestEnglish: request,
      requestLanguage: "EN",
      template: { title: topic, sections: DEMO_SECTIONS(topic).map((x) => ({ ...x, points: [] })) },
    },
    title: null,
    items: [],
    startedAt: at,
  };
}

/** POST /api/pages/{id}/writing { brief }: a blank page gets a plan. */
export function startWriting(u: UserData, me: UserDto, id: string, body: Body) {
  const brief = typeof (body as { brief?: unknown }).brief === "string" ? ((body as { brief: string }).brief).trim() : "";
  if (brief.length < 1 || brief.length > 2000) fail(400, "VALIDATION_ERROR", "The request is not valid.", { fields: { brief: "1–2000 characters" } });
  const next = clone(read(me.id));
  const p = findPage(next, id);
  p.writing = writingFor(brief, demoTopic(brief), now());
  commit(me.id, next);
  return json(dto(u, p));
}

/** PATCH /api/pages/{id}/writing { skip, rename, useTemplate, clear }. */
export function patchWriting(u: UserData, me: UserDto, id: string, body: Body) {
  const req = body as { skip?: string[]; rename?: { id: string; title: string }[]; useTemplate?: boolean; clear?: boolean };
  const next = clone(read(me.id));
  const p = findPage(next, id);
  if (req.clear) p.writing = null;
  const w = p.writing;
  if (w) {
    if (req.useTemplate && w.items.length === 0) {
      w.title = w.plan.template.title;
      w.items = w.plan.template.sections.map((x, i) => ({ ...x, id: `s${i + 1}`, status: "EMPTY", gist: null }));
    }
    const open = (itemId: string) => {
      const it = w.items.find((x) => x.id === itemId) ?? fail(404, "NOT_FOUND", "Not found.", { resource: "outlineItem" });
      if (it.status !== "EMPTY" && it.status !== "FAILED") fail(409, "CONFLICT", "This section can't change now.", { currentState: it.status });
      return it;
    };
    for (const itemId of req.skip ?? []) open(itemId).status = "SKIPPED";
    for (const r of req.rename ?? []) open(r.id).title = r.title.trim().slice(0, 120);
  }
  commit(me.id, next);
  return json(dto(u, p));
}

export function stopWriting(u: UserData, me: UserDto, id: string) {
  return json(dto(u, findPage(read(me.id), id)));
}

/** PAGE_OUTLINE apply: titles and EMPTY items s1… */
export function applyOutline(me: UserDto, id: string): { pageId: string; writing: PageWriting } {
  const next = clone(read(me.id));
  const p = findPage(next, id);
  const w = p.writing ?? fail(409, "CONFLICT", "This page has no plan.", { currentState: "NO_PLAN" });
  w.title = w.plan.template.title;
  w.items = w.plan.template.sections.map((x, i) => ({ ...x, id: `s${i + 1}`, status: "EMPTY", gist: null }));
  commit(me.id, next);
  return { pageId: p.id, writing: w };
}

/** The demo's text for one section (written before the stream, so the tokens and the result match). */
export function sectionText(me: UserDto, id: string, sectionId: string): { title: string; text: string } {
  const p = findPage(read(me.id), id);
  const w = p.writing ?? fail(409, "CONFLICT", "This page has no plan.", { currentState: "NO_PLAN" });
  const it = w.items.find((x) => x.id === sectionId) ?? fail(404, "NOT_FOUND", "Not found.", { resource: "outlineItem" });
  if (it.status !== "EMPTY" && it.status !== "FAILED") fail(409, "CONFLICT", "This section is already written.", { currentState: it.status });
  const topic = w.plan.topic;
  const text = [
    `${it.brief} This part of the page looks at ${topic.toLowerCase()} from one clear angle, so the reader can follow each step.`,
    `In the demo, Lumen writes sample text instead of real research. In the real app, a model you choose writes this section from the outline, and the harness checks the format before it reaches the page.`,
    `- One key idea about ${topic.toLowerCase()}\n- A second idea that builds on the first\n- A short example to make it concrete`,
  ].join("\n\n");
  return { title: it.title, text };
}

/** PAGE_SECTION apply: a PENDING auto-accept proposal, the item READY with its gist. */
export function applySection(me: UserDto, id: string, sectionId: string, groupId: string, turnId: string, made: { title: string; text: string }) {
  const next = clone(read(me.id));
  const p = findPage(next, id);
  const w = p.writing ?? fail(409, "CONFLICT", "This page has no plan.", { currentState: "NO_PLAN" });
  const it = w.items.find((x) => x.id === sectionId) ?? fail(404, "NOT_FOUND", "Not found.", { resource: "outlineItem" });
  it.status = "READY";
  it.gist = made.text.split(/(?<=\.)\s/)[0]?.slice(0, 300) ?? null;
  const proposal: PageProposalDto = {
    id: uid(),
    pageId: p.id,
    groupId,
    turnId,
    messageId: null,
    kind: "SECTION",
    op: null,
    tone: null,
    instruction: null,
    anchor: { kind: "END" },
    part: null,
    sectionId,
    text: made.text,
    title: made.title,
    join: "BLOCK",
    autoAccept: true,
    status: "PENDING",
    warnings: ["NO_SOURCES"],
    model: "lumen-demo",
    createdAt: now(),
    resolvedAt: null,
  };
  p.proposals = [...(p.proposals ?? []), proposal];
  commit(me.id, next);
  return { pageId: p.id, proposal, unchanged: false, writing: w };
}

/** POST /api/pages/{id}/document: what the copy is made from (the saved page, never pending suggestions). */
export function pageForCopy(me: UserDto, id: string): { title: string; content: string; copyOf: string | null } {
  const p = findPage(read(me.id), id);
  if (!p.content.trim()) fail(400, "VALIDATION_ERROR", "The request is not valid.", { fields: { content: "The page is empty" } });
  return { title: p.title, content: p.content, copyOf: p.documentCopy?.documentId ?? null };
}

export function setDocumentCopy(me: UserDto, id: string, documentId: string) {
  const next = clone(read(me.id));
  const p = findPage(next, id);
  p.documentCopy = { documentId, revision: p.revision };
  commit(me.id, next);
}

// ---- stage 3: Ask Lumen (PAGE_EDIT, PAGE_CONTINUE, PAGE_SECTION with `section`, translate) ----------------------------

const KHMER_CHARS = /[\u1780-\u17ff]/g;
const LATIN_CHARS = /[A-Za-z]/g;
const mostlyKhmer = (t: string) => (t.match(KHMER_CHARS)?.length ?? 0) > (t.match(LATIN_CHARS)?.length ?? 0);

/** Rule R3: another group's PENDING proposals (not the writer's auto-accept sections) refuse a new group. */
export function checkGroup(me: UserDto, id: string, groupId: string) {
  const p = findPage(read(me.id), id);
  const pending = (p.proposals ?? []).filter((x) => x.status === "PENDING" && !x.autoAccept);
  if (pending.some((x) => x.groupId !== groupId)) fail(409, "CONFLICT", "Decide on the pending suggestions first.", { currentState: "REVIEW" });
  if (pending.length >= 12) fail(409, "CONFLICT", "Decide on the pending suggestions first.", { currentState: "REVIEW" });
}

const sentences = (t: string) => t.match(/[^.!?។]+[.!?។]*\s*/g) ?? [t];
/** Capital letter after a sentence end (and at the start, unless the text is part of a sentence). */
let inlinePart = false;
const capital = (t: string) => t.replace(inlinePart ? /([.!?]\s+)([a-z])/g : /(^|[.!?]\s+)([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase());
const perParagraph = (md: string, fn: (para: string) => string) =>
  md
    .split(/\n{2,}/)
    .map((para) => (/^\s*(?:[-*+]|\d+[.)]|#|>|\|)/.test(para) ? para : fn(para)))
    .join("\n\n");

function editedText(op: PageOp, tone: PageTone | null, instruction: string, text: string, inline: boolean): string {
  inlinePart = inline;
  switch (op) {
    case "GRAMMAR":
      return perParagraph(text, (x) => capital(x.replace(/ {2,}/g, " ").replace(/\bi\b/g, "I").replace(/\s+([,.;:!?])/g, "$1").replace(/([^.!?។])\s*$/, inline ? "$1" : "$1.")));
    case "SHORTEN":
      return perParagraph(text, (x) => {
        const s = sentences(x);
        return s.length > 1 ? s.slice(0, Math.ceil(s.length / 2)).join("").trim() : x.split(/\s+/).slice(0, Math.max(3, Math.ceil(x.split(/\s+/).length * 0.6))).join(" ");
      });
    case "EXPAND":
      return perParagraph(text, (x) => `${x.trim()} ${inline ? "in a clear and concrete way" : "This matters because it shows how the idea works in practice, with one small example a reader can check."}`);
    case "TONE": {
      if (tone === "FORMAL") return text.replace(/\b(\w+)n't\b/g, "$1 not").replace(/\bit's\b/gi, "it is").replace(/\ba lot of\b/gi, "many");
      if (tone === "FRIENDLY") return inline ? text : perParagraph(text, (x) => `Here's the idea: ${x.trim()}`);
      if (tone === "SIMPLE") return perParagraph(text, (x) => sentences(x).map((s) => s.split(/,\s*/)[0].trim().replace(/[^.!?]$/, "$&.")).join(" "));
      return inline ? text : perParagraph(text, (x) => `This section argues that ${x.trim().replace(/^./, (c) => c.toLowerCase())}`);
    }
    case "CUSTOM":
      return inline ? `${text} (demo: "${instruction.slice(0, 60)}")` : `${text.trim()}\n\n*Demo: in the real app Lumen follows "${instruction.slice(0, 120)}" here.*`;
    default:
      return perParagraph(text, (x) => capital(x.replace(/\bvery /gi, "").replace(/\ba lot of\b/gi, "many").replace(/\bthing\b/g, "point").replace(/ {2,}/g, " ")));
  }
}

export type DemoEdit =
  | { refusal: string }
  | { refusal?: undefined; kind: PageProposalDto["kind"]; text: string; title: string | null; join: "BLOCK" | "INLINE"; unchanged: boolean; warnings: PageProposalDto["warnings"] };

/** What the demo "writes" for a page task (decided before the stream, so the tokens and the result match). */
export function demoEdit(me: UserDto, id: string, task: string, input: Record<string, unknown>): DemoEdit {
  findPage(read(me.id), id);
  const anchor = input.anchor as PageAnchor | undefined;
  if (task === "PAGE_EDIT") {
    const text = typeof input.text === "string" ? input.text : "";
    if (!text.trim() || text.length > 6000) fail(400, "VALIDATION_ERROR", "Invalid request.", { fields: { text: "1-6000 characters" } });
    // Refused before the model runs (blocked, category page_limit), like the real app on a model that is not Khmer-native.
    if (mostlyKhmer(text)) return { refusal: "Lumen can't rewrite Khmer text with this model yet. You can translate it." };
    const inline = anchor?.kind === "RANGE" && anchor.inline;
    const op = (input.op as PageOp) ?? "IMPROVE";
    const out = editedText(op, (input.tone as PageTone) ?? null, typeof input.instruction === "string" ? input.instruction : "", text, inline);
    const unchanged = out.trim() === text.trim();
    return { kind: "EDIT", text: out, title: null, join: inline ? "INLINE" : "BLOCK", unchanged, warnings: op === "EXPAND" ? ["NO_SOURCES"] : [] };
  }
  if (task === "PAGE_CONTINUE") {
    const heading = typeof input.sectionHeading === "string" && input.sectionHeading ? input.sectionHeading.toLowerCase() : "this topic";
    return {
      kind: "CONTINUE",
      text: `Building on this, the next step is to look at ${heading} from the reader's side: what they already know, what they need next, and one example that ties it together. In the demo, Lumen writes sample text; in the real app your model continues from the text before the cursor.`,
      title: null, join: "BLOCK", unchanged: false, warnings: ["NO_SOURCES"],
    };
  }
  // PAGE_SECTION with `section: { about }`: the heading is made by code from `about`.
  const section = (input.section ?? {}) as { title?: string; about?: string };
  const about = (section.about ?? "").trim();
  if (!about) fail(400, "VALIDATION_ERROR", "Invalid request.", { fields: { "section.about": "1-500 characters" } });
  const title = (section.title ?? about.split(/\s+/).slice(0, 6).join(" ")).replace(/^./, (c) => c.toUpperCase()).replace(/[.?!]$/, "").slice(0, 120);
  return {
    kind: "SECTION",
    title,
    text: `This section covers ${about.replace(/[.?!]$/, "")}. It starts with the main idea, then gives the reasons and one example.\n\n- The main idea in one sentence\n- Why it matters for the reader\n- One example to make it concrete`,
    join: "BLOCK", unchanged: false, warnings: ["NO_SOURCES"],
  };
}

/** Adds the result as a PENDING proposal (never auto-accepted: the person decides). */
export function applyEdit(me: UserDto, id: string, made: Exclude<DemoEdit, { refusal: string }>, input: Record<string, unknown>, turnId: string | null, op?: PageOp | null) {
  const next = clone(read(me.id));
  const p = findPage(next, id);
  if (made.unchanged) return { pageId: p.id, proposal: null, unchanged: true };
  const part = input.part as { index: number; total: number } | undefined;
  const groupId = typeof input.groupId === "string" ? input.groupId : uid();
  // Try again of one part: the same group and part index replace that part's earlier (rejected) row.
  const proposal: PageProposalDto = {
    id: uid(), pageId: p.id, groupId, turnId, messageId: null, kind: made.kind,
    op: op ?? (typeof input.op === "string" ? (input.op as PageOp) : null), tone: (input.tone as PageTone) ?? null,
    instruction: typeof input.instruction === "string" ? input.instruction : null,
    anchor: (input.anchor as PageAnchor) ?? { kind: "END" }, part: part ?? null, sectionId: null,
    text: made.text, title: made.title, join: made.join, autoAccept: false, status: "PENDING", warnings: made.warnings,
    model: "lumen-demo", createdAt: now(), resolvedAt: null,
  };
  p.proposals = [...(p.proposals ?? []), proposal];
  commit(me.id, next);
  return { pageId: p.id, proposal, unchanged: false };
}

/** POST /api/pages/{id}/translate: a canned "translation" (the demo has no NLLB), a TRANSLATE proposal or a preview. */
export function translatePage(me: UserDto, id: string, body: Record<string, unknown>) {
  findPage(read(me.id), id);
  const text = typeof body.text === "string" ? body.text : "";
  const target = body.target === "KM" ? "KM" : body.target === "EN" ? "EN" : null;
  if (!text.trim() || !target) fail(400, "VALIDATION_ERROR", "Invalid request.", { fields: { text: "1-6000 characters", target: "EN or KM" } });
  if ([...text].length > 6000) fail(413, "PAYLOAD_TOO_LARGE", "Too long.", { maxChars: 6000, chars: [...text].length });
  const anchor = body.anchor as PageAnchor | undefined;
  const inline = anchor?.kind === "RANGE" && anchor.inline;
  const out = target === "KM"
    ? (inline ? `ការបកប្រែគំរូ (Demo)៖ ${text}` : `**ការបកប្រែគំរូ (Demo)៖** នៅក្នុងកម្មវិធីពិត អត្ថបទនេះត្រូវបានបកប្រែជាភាសាខ្មែរដោយម៉ូដែលបកប្រែនៅលើកុំព្យូទ័ររបស់អ្នក។\n\n${text}`)
    : (inline ? `Sample translation (demo): ${text}` : `**Sample translation (demo):** in the real app this text is translated to English by the translation model on your computer.\n\n${text}`);
  if (body.preview === true) return json({ text: out });
  const groupId = typeof body.groupId === "string" ? body.groupId : uid();
  checkGroup(me, id, groupId);
  const r = applyEdit(me, id, { kind: "TRANSLATE", text: out, title: null, join: inline ? "INLINE" : "BLOCK", unchanged: false, warnings: ["MACHINE_TRANSLATED"] }, { ...body, groupId }, null, null);
  return json(r.proposal, 201);
}
