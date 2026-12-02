"use client";

import { useSyncExternalStore } from "react";
import { api, apiFetch, ApiError } from "@/lib/api";
import type { PageDto, PageSaveResult, SavePageRequest } from "@/types/api";
import { readDraft, removeDraft, writeDraft } from "./drafts";
import { patchPageRow, removePageRow } from "./list-store";
import type { PageEditorHandle } from "./types";

/**
 * One open page: its text, its save queue and its state (ticket s1 "Save constants"). Module-level and keyed by page
 * id, so it survives the route remount in app/(app)/template.tsx; the queue follows the one in lib/rules.ts.
 *
 * - Markdown is serialised only when the save timer fires (1500 ms after the last change, at most 10 s apart), never
 *   on a keystroke. Title and content share the one queue. One request at a time.
 * - Before each request the text goes to a draft on this device; a success removes it.
 * - Retries after 2, 5 and 15 s, then "Couldn't save. Retry". 413 stops, 401 pauses, 404 ends editing.
 * - 409: re-read; the server holding exactly what was sent is a lost answer (adopt its revision), else the conflict dialog.
 * - BroadcastChannel `lumen-pages`: one tab edits a page, the others read it.
 */

export type SaveStatus = "idle" | "saving" | "saved" | "offline" | "failed" | "tooBig" | "signedOut" | "rateLimited" | "quota";
export type PageMode = "loading" | "ready" | "notFound" | "deleted" | "error";

export interface PageCopy {
  title: string;
  content: string;
}

export interface PageState {
  id: string;
  mode: PageMode;
  page: PageDto | null;
  /** The title field. */
  title: string;
  status: SaveStatus;
  savedAt: string | null;
  /** Unsaved changes in this tab. */
  dirty: boolean;
  /** Another tab edits this page; this one is read-only. */
  otherTab: boolean;
  /** "Edit here instead" is under way. */
  takingOver: boolean;
  conflict: { mine: PageCopy; other: PageCopy & { revision: number; updatedAt: string } } | null;
  /** Text the person can copy after the page was deleted. */
  orphan: string | null;
  notices: { restoredDraft: boolean; draftRefused: boolean; historyFull: boolean; pasteRefused: boolean; nearLimit: boolean };
  /** "quota" status: storage of the account (or the demo browser) is full. */
  quotaDemo: boolean;
}

type Entry = {
  state: PageState;
  userId: string;
  editor: PageEditorHandle | null;
  /** Last text the server confirmed. */
  saved: PageCopy;
  revision: number;
  /** Full text when no editor is bound (before mount, after a replace). */
  content: string;
  /** Bumped on every change; a save knows which change it carried. */
  changes: number;
  savedChanges: number;
  debounce: ReturnType<typeof setTimeout> | null;
  ceiling: ReturnType<typeof setTimeout> | null;
  retry: ReturnType<typeof setTimeout> | null;
  attempt: number;
  inFlight: Promise<void> | null;
  again: boolean;
  untitled: string;
  lastRead: number;
  draftFailed: boolean;
  /** Takes the new text when the page is replaced (draft, conflict, re-read): editor.setMarkdown. */
  replaced: number;
  /** Stage 2: sent with the next save and cleared when it succeeds (accepted AI sections, an AI title). */
  extra: { resolve: { id: string; outcome: "ACCEPTED" | "REJECTED" | "STALE" }[]; titleSource: "AI" | null };
};

const DEBOUNCE_MS = 1500;
const CEILING_MS = 10_000;
const RETRIES = [2000, 5000, 15_000];
const KEEPALIVE_MAX = 60_000;
const REREAD_MS = 60_000;

const entries = new Map<string, Entry>();
const tabId = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Math.random());
const bytes = (s: string) => new TextEncoder().encode(s).length;

const EMPTY: PageState = {
  id: "",
  mode: "loading",
  page: null,
  title: "",
  status: "idle",
  savedAt: null,
  dirty: false,
  otherTab: false,
  takingOver: false,
  conflict: null,
  orphan: null,
  notices: { restoredDraft: false, draftRefused: false, historyFull: false, pasteRefused: false, nearLimit: false },
  quotaDemo: false,
};

/** Subscribers per page id (a component may subscribe before the page is opened). */
const watchers = new Map<string, Set<() => void>>();
const notify = (id: string) => watchers.get(id)?.forEach((f) => f());

function update(e: Entry, patch: Partial<PageState>) {
  e.state = { ...e.state, ...patch };
  notify(e.state.id);
}

// ---- other tabs -----------------------------------------------------------------------------------------------------

type Msg = { type: "saved" | "editing" | "deleted" | "hello"; pageId: string; tabId: string; revision?: number; to?: string; takeover?: boolean };
let channel: BroadcastChannel | null = null;
const waiting = new Map<string, (m: Msg) => void>();

function post(m: Omit<Msg, "tabId">) {
  try {
    channel?.postMessage({ ...m, tabId });
  } catch {
    // channel closed
  }
}

function openChannel() {
  if (channel || typeof BroadcastChannel === "undefined") return;
  channel = new BroadcastChannel("lumen-pages");
  channel.onmessage = (ev: MessageEvent<Msg>) => {
    const m = ev.data;
    if (!m || m.tabId === tabId) return;
    const listener = waiting.get(`${m.pageId}:${m.type}`);
    if (listener && (!m.to || m.to === tabId)) listener(m);
    const e = entries.get(m.pageId);
    if (!e || e.state.mode !== "ready") return;
    if (m.type === "hello" && !e.state.otherTab && e.editor) post({ type: "editing", pageId: m.pageId, to: m.tabId });
    if (m.type === "editing" && m.takeover && !e.state.otherTab) {
      // Another tab takes over: save what is here first, then read only.
      void flush(e).then(() => {
        post({ type: "saved", pageId: m.pageId, revision: e.revision, to: m.tabId });
        update(e, { otherTab: true });
        e.editor?.setReadOnly(true);
      });
    }
    if (m.type === "saved" && e.state.otherTab && typeof m.revision === "number" && m.revision !== e.revision) void reread(e, true);
    if (m.type === "deleted") endDeleted(e);
  };
}

function waitFor(pageId: string, type: Msg["type"], ms: number): Promise<Msg | null> {
  return new Promise((resolve) => {
    const key = `${pageId}:${type}`;
    const t = setTimeout(() => {
      waiting.delete(key);
      resolve(null);
    }, ms);
    waiting.set(key, (m) => {
      clearTimeout(t);
      waiting.delete(key);
      resolve(m);
    });
  });
}

// ---- reading ---------------------------------------------------------------------------------------------------------

const getPage = (id: string) => apiFetch(`/api/pages/${id}`, {}, false, true).then((r) => r.json() as Promise<PageDto>);

function adopt(e: Entry, page: PageDto) {
  e.saved = { title: page.title, content: page.content };
  e.revision = page.revision;
  e.lastRead = Date.now();
}

/** Puts new text on screen (clears undo history). */
function replaceText(e: Entry, copy: PageCopy) {
  e.content = copy.content;
  e.replaced++;
  update(e, { title: copy.title });
  e.editor?.setMarkdown(copy.content);
}

async function reread(e: Entry, show: boolean) {
  try {
    const page = await getPage(e.state.id);
    if (e.state.dirty || e.inFlight) return;
    const moved = page.revision !== e.revision;
    adopt(e, page);
    update(e, { page });
    if (moved && show) replaceText(e, { title: page.title, content: page.content });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) endDeleted(e);
  }
}

function endDeleted(e: Entry) {
  clearTimers(e);
  const text = e.editor ? e.editor.getMarkdown() : e.content;
  e.editor?.setReadOnly(true);
  removeDraft(e.userId, e.state.id);
  removePageRow(e.state.id);
  update(e, { mode: "deleted", orphan: text.trim() ? text : null, dirty: false, status: "idle" });
}

// ---- opening ---------------------------------------------------------------------------------------------------------

/** Opens (or returns) the store of a page; loads it once. */
export function openPage(id: string, userId: string): Entry {
  openChannel();
  let e = entries.get(id);
  if (e && e.userId === userId) return e;
  e = {
    state: { ...EMPTY, id },
    userId,
    editor: null,
    saved: { title: "", content: "" },
    revision: 0,
    content: "",
    changes: 0,
    savedChanges: 0,
    debounce: null,
    ceiling: null,
    retry: null,
    attempt: 0,
    inFlight: null,
    again: false,
    untitled: "Untitled page",
    lastRead: 0,
    draftFailed: false,
    replaced: 0,
    extra: { resolve: [], titleSource: null },
  };
  entries.set(id, e);
  notify(id);
  void load(e);
  return e;
}

async function load(e: Entry) {
  const id = e.state.id;
  const other = channel ? waitFor(id, "editing", 300) : Promise.resolve(null);
  post({ type: "hello", pageId: id });
  let page: PageDto;
  try {
    page = await getPage(id);
  } catch (err) {
    const draft = readDraft(e.userId, id);
    if (err instanceof ApiError && err.status === 404) {
      if (draft) {
        removeDraft(e.userId, id);
        update(e, { mode: "deleted", orphan: draft.content });
      } else update(e, { mode: "notFound" });
    } else update(e, { mode: "error" });
    return;
  }
  const holder = await other;
  adopt(e, page);
  e.content = page.content;
  update(e, { mode: "ready", page, title: page.title, otherTab: !!holder, savedAt: page.updatedAt });

  const draft = readDraft(e.userId, id);
  if (!draft || holder) return;
  if (draft.content === page.content && draft.title === page.title) {
    removeDraft(e.userId, id);
  } else if (draft.baseRevision === page.revision) {
    // Text that never reached the server: put it back and save it.
    replaceText(e, { title: draft.title, content: draft.content });
    update(e, { notices: { ...e.state.notices, restoredDraft: true } });
    markChanged(e);
  } else {
    update(e, {
      conflict: {
        mine: { title: draft.title, content: draft.content },
        other: { title: page.title, content: page.content, revision: page.revision, updatedAt: page.updatedAt },
      },
    });
  }
}

/** Retry a page that failed to load. */
export function reloadPage(id: string) {
  const e = entries.get(id);
  if (!e) return;
  update(e, { mode: "loading" });
  void load(e);
}

// ---- the editor ------------------------------------------------------------------------------------------------------

export function bindEditor(id: string, editor: PageEditorHandle): { content: string; readOnly: boolean } {
  const e = entries.get(id);
  if (!e) return { content: "", readOnly: true };
  e.editor = editor;
  return { content: e.content, readOnly: isLocked(e) };
}

/** The editor is going away: keep its text, save what is pending. Old editor destroyed before a new one mounts. */
export function unbindEditor(id: string, editor: PageEditorHandle) {
  const e = entries.get(id);
  if (!e || e.editor !== editor) return;
  if (e.state.dirty) e.content = editor.getMarkdown();
  e.editor = null;
}

const isLocked = (e: Entry) => e.state.mode !== "ready" || e.state.otherTab || !!e.state.conflict;

const isOffline = () => typeof navigator !== "undefined" && !navigator.onLine;

export function markChanged(e: Entry) {
  if (isLocked(e)) return;
  e.changes++;
  if (!e.state.dirty) update(e, { dirty: true });
  if (e.state.status === "signedOut" || e.state.status === "quota") {
    saveDraftOnly(e);
    return;
  }
  if (isOffline()) {
    // No request while the browser is offline (it would only fail): keep a draft, say so, send when back.
    if (e.state.status !== "offline") update(e, { status: "offline" });
    saveDraftOnly(e);
    return;
  }
  if (e.debounce) clearTimeout(e.debounce);
  e.debounce = setTimeout(() => void flush(e), DEBOUNCE_MS);
  e.ceiling ??= setTimeout(() => void flush(e), CEILING_MS);
}

export function changed(id: string) {
  const e = entries.get(id);
  if (e) markChanged(e);
}

export function setTitle(id: string, title: string) {
  const e = entries.get(id);
  if (!e || isLocked(e)) return;
  update(e, { title });
  markChanged(e);
}

export function setUntitledText(id: string, text: string) {
  const e = entries.get(id);
  if (e) e.untitled = text;
}

function clearTimers(e: Entry) {
  if (e.debounce) clearTimeout(e.debounce);
  if (e.ceiling) clearTimeout(e.ceiling);
  if (e.retry) clearTimeout(e.retry);
  e.debounce = e.ceiling = e.retry = null;
}

function current(e: Entry): PageCopy & { words: number | undefined } {
  const content = e.editor ? e.editor.getMarkdown() : e.content;
  const title = e.state.title.trim() || e.untitled;
  return { title, content, words: e.editor?.wordCount() };
}

function saveDraftOnly(e: Entry) {
  const now = current(e);
  e.content = now.content;
  stashDraft(e, now);
}

function stashDraft(e: Entry, copy: PageCopy) {
  const ok = writeDraft(e.userId, e.state.id, { baseRevision: e.revision, title: copy.title, content: copy.content, at: Date.now() });
  e.draftFailed = !ok;
  if (!ok && !e.state.notices.draftRefused) update(e, { notices: { ...e.state.notices, draftRefused: true } });
}

// ---- saving ----------------------------------------------------------------------------------------------------------

/** Sends the current text now (timer, panel close, route change, tab hidden). `leaving`: may use keepalive. */
export function flushPage(id: string, leaving = false): Promise<void> {
  const e = entries.get(id);
  return e ? flush(e, leaving) : Promise.resolve();
}

async function flush(e: Entry, leaving = false): Promise<void> {
  if (e.debounce) clearTimeout(e.debounce);
  if (e.ceiling) clearTimeout(e.ceiling);
  e.debounce = e.ceiling = null;
  if (e.inFlight) {
    e.again = true;
    return e.inFlight;
  }
  if (!e.state.dirty || isLocked(e)) return;
  const paused = e.state.status === "signedOut" || e.state.status === "quota" || isOffline();
  if (paused) {
    if (isOffline() && e.state.status !== "offline") update(e, { status: "offline" });
    saveDraftOnly(e);
    return;
  }
  const sent = current(e);
  const carried = e.changes;
  const extra = { resolve: [...e.extra.resolve], titleSource: e.extra.titleSource };
  if (sent.content === e.saved.content && sent.title === e.saved.title && !extra.resolve.length) {
    e.savedChanges = carried;
    removeDraft(e.userId, e.state.id);
    update(e, { dirty: false, status: e.state.status === "idle" ? "idle" : "saved" });
    return;
  }
  stashDraft(e, sent);
  update(e, { status: "saving" });
  const body: SavePageRequest = { expectedRevision: e.revision, content: sent.content };
  if (sent.title !== e.saved.title) body.title = sent.title;
  if (body.title !== undefined && extra.titleSource) body.titleSource = extra.titleSource;
  if (extra.resolve.length) body.resolve = extra.resolve;
  if (sent.words !== undefined) body.wordCount = sent.words;
  e.inFlight = send(e, body, sent, carried, leaving).finally(() => {
    e.inFlight = null;
    if (e.again) {
      e.again = false;
      void flush(e);
    }
  });
  return e.inFlight;
}

async function send(e: Entry, body: SavePageRequest, sent: PageCopy, carried: number, leaving: boolean) {
  const json = JSON.stringify(body);
  try {
    const res = await apiFetch(
      `/api/pages/${e.state.id}`,
      { method: "PATCH", body: json, keepalive: leaving && bytes(json) < KEEPALIVE_MAX },
      false,
      true,
    );
    const r = (await res.json()) as PageSaveResult;
    // What this request carried is done; anything added meanwhile goes with the next save.
    const n = body.resolve?.length ?? 0;
    e.extra = { resolve: e.extra.resolve.slice(n), titleSource: body.titleSource !== undefined ? null : e.extra.titleSource };
    saved(e, sent, carried, r.revision, r.updatedAt, r.historyFull, body.wordCount);
  } catch (err) {
    await failed(e, err, sent, carried);
  }
}

// ---- stage 2: the AI writing run ------------------------------------------------------------------------------------

export function pageEditor(id: string): PageEditorHandle | null {
  return entries.get(id)?.editor ?? null;
}

/** The page as this tab knows it (null before it loaded). */
export function pageNow(id: string): { page: PageDto; revision: number; locked: boolean } | null {
  const e = entries.get(id);
  if (!e || !e.state.page || e.state.mode !== "ready") return null;
  return { page: e.state.page, revision: e.revision, locked: isLocked(e) };
}

/**
 * The page the server answered with after a restore: it becomes the saved copy and the text on screen (undo history
 * cleared). Placed suggestions are gone (the restore made them STALE).
 */
export function adoptRestored(id: string, page: PageDto) {
  const e = entries.get(id);
  if (!e) return;
  adopt(e, page);
  e.editor?.proposals.clear();
  update(e, { page, dirty: false });
  replaceText(e, { title: page.title, content: page.content });
}

/** New `writing`, proposals or limits from the server; the text on screen is not touched. */
export function setPageMeta(id: string, page: PageDto) {
  const e = entries.get(id);
  if (!e || !e.state.page) return;
  update(e, { page: { ...e.state.page, writing: page.writing, proposals: page.proposals, aiBusy: page.aiBusy, writingProgress: page.writingProgress, sources: page.sources } });
}

/** A title written by Lumen (titleSource AI); the person's own title is never replaced by the caller. */
export function setAiTitle(id: string, title: string) {
  const e = entries.get(id);
  if (!e || isLocked(e)) return;
  e.extra.titleSource = "AI";
  update(e, { title });
  markChanged(e);
}

/**
 * Saves the text on screen now together with the outcome of AI proposals (one PATCH, rule 3 of §6.13). Resolves true
 * when that save went through.
 */
export async function saveWithResolve(id: string, resolve: { id: string; outcome: "ACCEPTED" | "REJECTED" | "STALE" }[]): Promise<boolean> {
  const e = entries.get(id);
  if (!e) return false;
  e.extra.resolve.push(...resolve);
  if (!e.state.dirty) update(e, { dirty: true });
  e.changes++;
  await flush(e);
  // A save already running sends this with its follow-up.
  for (let i = 0; e.inFlight && i < 5; i++) await e.inFlight;
  return !resolve.some((r) => e.extra.resolve.some((x) => x.id === r.id));
}

function saved(e: Entry, sent: PageCopy, carried: number, revision: number, updatedAt: string, historyFull: boolean, words?: number) {
  e.saved = sent;
  e.revision = revision;
  e.savedChanges = carried;
  e.attempt = 0;
  e.lastRead = Date.now();
  const dirty = e.changes !== carried;
  if (!dirty) {
    removeDraft(e.userId, e.state.id);
    e.content = sent.content;
  }
  const page = e.state.page ? { ...e.state.page, title: sent.title, content: sent.content, revision, updatedAt } : null;
  update(e, {
    page,
    dirty,
    status: "saved",
    savedAt: updatedAt,
    notices: historyFull ? { ...e.state.notices, historyFull: true } : e.state.notices,
  });
  patchPageRow(e.state.id, { title: sent.title, revision, updatedAt, ...(words !== undefined ? { wordCount: words } : {}) });
  post({ type: "saved", pageId: e.state.id, revision });
  if (dirty) markChanged(e);
}

async function failed(e: Entry, err: unknown, sent: PageCopy, carried: number) {
  const status = err instanceof ApiError ? err.status : 0;
  if (status === 409) {
    // The answer may have been lost: the server holding exactly our text means it was saved.
    try {
      const page = await getPage(e.state.id);
      if (page.content === sent.content && page.title === sent.title) {
        saved(e, sent, carried, page.revision, page.updatedAt, false);
        return;
      }
      update(e, {
        status: "idle",
        conflict: { mine: sent, other: { title: page.title, content: page.content, revision: page.revision, updatedAt: page.updatedAt } },
      });
      e.editor?.setReadOnly(true);
    } catch (again) {
      await failed(e, again, sent, carried);
    }
    return;
  }
  if (status === 404) return endDeleted(e);
  if (status === 413) return void update(e, { status: "tooBig" });
  if (status === 401) return void update(e, { status: "signedOut" });
  if (status === 429 && err instanceof ApiError && err.code === "QUOTA_EXCEEDED") {
    return void update(e, { status: "quota", quotaDemo: err.details?.demo === true });
  }
  if (status === 429) {
    const wait = Number(err instanceof ApiError ? err.details?.retryAfterSeconds : 0) || 10;
    update(e, { status: "rateLimited" });
    e.retry = setTimeout(() => void flush(e), wait * 1000);
    return;
  }
  if (status === 0 && isOffline()) return void update(e, { status: "offline" });
  if (e.attempt < RETRIES.length) {
    e.retry = setTimeout(() => void flush(e), RETRIES[e.attempt]);
    e.attempt++;
    update(e, { status: "saving" });
    return;
  }
  e.attempt = 0;
  update(e, { status: "failed" });
}

/** The Retry button, Sign in done, Online again. */
export function retrySave(id: string) {
  const e = entries.get(id);
  if (!e) return;
  e.attempt = 0;
  update(e, { status: "saving" });
  void flush(e);
}

// ---- conflicts, other tabs, deleting ----------------------------------------------------------------------------------

export async function keepMine(id: string) {
  const e = entries.get(id);
  const c = e?.state.conflict;
  if (!e || !c) return;
  const body: SavePageRequest = { expectedRevision: c.other.revision, title: c.mine.title, content: c.mine.content, force: true };
  try {
    const res = await apiFetch(`/api/pages/${id}`, { method: "PATCH", body: JSON.stringify(body) }, false, true);
    const r = (await res.json()) as PageSaveResult;
    update(e, { conflict: null });
    e.editor?.setReadOnly(false);
    if ((e.editor ? e.editor.getMarkdown() : e.content) !== c.mine.content) replaceText(e, c.mine);
    saved(e, c.mine, e.changes, r.revision, r.updatedAt, r.historyFull);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) endDeleted(e);
    else throw err;
  }
}

export async function useOther(id: string) {
  const e = entries.get(id);
  const c = e?.state.conflict;
  if (!e || !c) return;
  // My text is kept in the history first, so nothing is lost.
  await apiFetch(`/api/pages/${id}/versions`, { method: "POST", body: JSON.stringify({ title: c.mine.title, content: c.mine.content }) }, false, true);
  e.saved = { title: c.other.title, content: c.other.content };
  e.revision = c.other.revision;
  e.savedChanges = e.changes;
  removeDraft(e.userId, id);
  update(e, { conflict: null, dirty: false, status: "saved", savedAt: c.other.updatedAt });
  e.editor?.setReadOnly(false);
  replaceText(e, c.other);
}

/** "Edit here instead": the other tab saves and steps back, this one re-reads and edits. */
export async function editHere(id: string) {
  const e = entries.get(id);
  if (!e || !e.state.otherTab) return;
  update(e, { takingOver: true });
  const answered = waitFor(id, "saved", 3000);
  post({ type: "editing", pageId: id, takeover: true });
  await answered;
  try {
    const page = await getPage(id);
    adopt(e, page);
    update(e, { page, otherTab: false, takingOver: false });
    replaceText(e, { title: page.title, content: page.content });
    e.editor?.setReadOnly(false);
  } catch (err) {
    update(e, { takingOver: false });
    if (err instanceof ApiError && err.status === 404) endDeleted(e);
  }
}

export async function deletePage(id: string) {
  const e = entries.get(id);
  const rev = e?.revision;
  if (e) clearTimers(e);
  try {
    await api.del(`/api/pages/${id}${rev !== undefined ? `?expectedRevision=${rev}` : ""}`);
  } catch (err) {
    // Changed meanwhile (another tab saved): delete what is there now.
    if (!(err instanceof ApiError && err.status === 409)) throw err;
    await api.del(`/api/pages/${id}`);
  }
  removePageRow(id);
  post({ type: "deleted", pageId: id });
  if (e) {
    removeDraft(e.userId, id);
    e.editor?.setReadOnly(true);
    update(e, { mode: "deleted", dirty: false });
    entries.delete(id);
  }
}

/**
 * Leaving a page in the app (unmount). A blank page that was never touched (default title, no text, revision 0) is
 * deleted with expectedRevision=0; any other page saves what is pending.
 */
export function leavePage(id: string) {
  const e = entries.get(id);
  if (!e) return;
  const p = e.state.page;
  const empty = !(e.editor ? e.editor.getMarkdown() : e.content).trim();
  if (
    p &&
    e.state.mode === "ready" &&
    !e.state.otherTab &&
    p.titleSource === "DEFAULT" &&
    e.revision === 0 &&
    !e.state.dirty &&
    empty
  ) {
    clearTimers(e);
    entries.delete(id);
    removePageRow(id);
    void api.del(`/api/pages/${id}?expectedRevision=0`).catch(() => undefined);
    return;
  }
  void flush(e, true);
}

/** Focus came back to the tab: a clean page that was read more than 60 s ago is read again. */
export function refreshIfStale(id: string) {
  const e = entries.get(id);
  if (!e || e.state.mode !== "ready" || e.state.dirty || e.inFlight) return;
  if (Date.now() - e.lastRead < REREAD_MS) return;
  void reread(e, true);
}

export function onlineAgain(id: string) {
  const e = entries.get(id);
  if (!e) return;
  if (e.state.status === "offline") {
    // A page locked meanwhile (conflict dialog, another tab) waits for that choice; it saves from there.
    const send = e.state.dirty && !isLocked(e);
    update(e, { status: send ? "saving" : "saved" });
    if (send) void flush(e);
  }
}

export function wentOffline(id: string) {
  const e = entries.get(id);
  if (e && e.state.dirty) update(e, { status: "offline" });
}

export function setNotice(id: string, key: keyof PageState["notices"], on: boolean) {
  const e = entries.get(id);
  if (e && e.state.notices[key] !== on) update(e, { notices: { ...e.state.notices, [key]: on } });
}

/** Unsaved text this browser could not keep: the only case for the browser's own leave prompt. */
export function needsLeavePrompt(id: string): boolean {
  const e = entries.get(id);
  return !!e && e.state.dirty && e.draftFailed;
}

/** The text on screen (for "Copy my text"). */
export function textOf(id: string): string {
  const e = entries.get(id);
  if (!e) return "";
  return e.state.orphan ?? (e.editor ? e.editor.getMarkdown() : e.content);
}

/** The page's state now, outside React (null when the page is not open in this tab). */
export const pageStateNow = (id: string): PageState | null => entries.get(id)?.state ?? null;

export function usePageState(id: string): PageState {
  return useSyncExternalStore(
    (f) => {
      let set = watchers.get(id);
      if (!set) watchers.set(id, (set = new Set()));
      set.add(f);
      return () => {
        set.delete(f);
        if (set.size === 0) watchers.delete(id);
      };
    },
    () => entries.get(id)?.state ?? EMPTY,
    () => EMPTY,
  );
}

/** Bumped when the page text was replaced from outside the editor. */
export const replacedCount = (id: string) => entries.get(id)?.replaced ?? 0;
