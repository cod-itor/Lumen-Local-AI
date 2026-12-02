"use client";

import { useSyncExternalStore } from "react";
import { api, ApiError } from "@/lib/api";
import { runTask, type TaskOutcome } from "@/lib/harness/runTask";
import type { OutlineItem, PageDto, PageProposalDto, PageWriting, ProviderDto, TurnDto } from "@/types/api";
import { flushPage, pageEditor, pageNow, saveWithResolve, setAiTitle, setPageMeta } from "./store";

/**
 * Lumen writing a page (ticket s2-frontend-ai-write, "The run"): the browser drives it, because a visitor's own model
 * generates in the browser. Outline first (PAGE_OUTLINE), then one PAGE_SECTION turn per EMPTY item, each inserted in
 * outline order and saved with `resolve: ACCEPTED`, then an AI_WRITE version.
 *
 * Module-level per page id, so it survives a re-render of the page. Decision (correction 2): when the editor unmounts
 * the run pauses after the current turn and the page shows "Continue writing"; a section finished meanwhile stays a
 * PENDING auto-accept proposal on the server and is inserted the next time the page opens (`applyPending`). A run is
 * never restarted by itself after a reload.
 */

export type RunPhase =
  | "idle"
  | "planning"
  | "writing"
  | "waiting" // 429: counting down
  | "paused" // stopped by Stop, an error, or the editor going away: "Continue writing"
  | "outlineFailed"
  | "otherTab"
  | "blocked"
  | "done";

export interface RunState {
  phase: RunPhase;
  /** The item being written. */
  current: string | null;
  /** Queue position (`QUEUED`), "fixing" (retry), or null. */
  stage: "queued" | "fixing" | "retrying" | null;
  queuePos: number | null;
  waitUntil: number | null;
  /** Why the run paused: "stopped", an error code, or null. */
  reason: string | null;
  /** Guard notice of a blocked section, or a COMPLETED turn's notice (shown once). */
  notice: string | null;
  /** Sections written in this run. */
  written: number;
}

const IDLE: RunState = { phase: "idle", current: null, stage: null, queuePos: null, waitUntil: null, reason: null, notice: null, written: 0 };
const MAX_WAIT_S = 120;

type Run = { state: RunState; abort: AbortController | null; turnId: string | null; seq: number };
const runs = new Map<string, Run>();
const subs = new Map<string, Set<() => void>>();

function get(id: string): Run {
  let r = runs.get(id);
  if (!r) {
    r = { state: IDLE, abort: null, turnId: null, seq: 0 };
    runs.set(id, r);
  }
  return r;
}
function set(id: string, patch: Partial<RunState>) {
  const r = get(id);
  r.state = { ...r.state, ...patch };
  subs.get(id)?.forEach((f) => f());
}

export function useRun(id: string): RunState {
  return useSyncExternalStore(
    (f) => {
      let s = subs.get(id);
      if (!s) subs.set(id, (s = new Set()));
      s.add(f);
      return () => s.delete(f);
    },
    () => runs.get(id)?.state ?? IDLE,
    () => IDLE,
  );
}

/** The chat opened a page that Lumen should write now (consumed once by the page when its editor is ready). */
const requested = new Set<string>();
export function requestRun(id: string) {
  requested.add(id);
}
export function takeRunRequest(id: string): boolean {
  return requested.delete(id);
}

export const isRunning = (s: RunState) => s.phase === "planning" || s.phase === "writing" || s.phase === "waiting";

/** Items still to write, in outline order. */
export const pendingItems = (w: PageWriting | null) => (w ? w.items.filter((i) => i.status === "EMPTY") : []);

const read = (id: string) => api.get<PageDto>(`/api/pages/${id}`);
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

/** Titles of later items already written: a section goes before the first of them found in the text (rule R5). */
const laterReady = (items: OutlineItem[], id: string) => {
  const i = items.findIndex((x) => x.id === id);
  return items.slice(i + 1).filter((x) => x.status === "READY").map((x) => x.title);
};

const sectionMarkdown = (p: PageProposalDto) => `${p.title ? `## ${p.title}\n\n` : ""}${p.text.trim()}\n`;

/** Inserts finished sections that are still PENDING with autoAccept (written while the page was closed). Once per open. */
export async function applyPending(id: string): Promise<void> {
  const now = pageNow(id);
  const editor = pageEditor(id);
  if (!now || !editor || now.locked || isRunning(get(id).state)) return;
  const items = now.page.writing?.items ?? [];
  const order = (p: PageProposalDto) => items.findIndex((x) => x.id === p.sectionId);
  const pending = now.page.proposals
    .filter((p) => p.status === "PENDING" && p.autoAccept && p.kind === "SECTION")
    .sort((a, b) => order(a) - order(b));
  if (!pending.length) return;
  const done: { id: string; outcome: "ACCEPTED" }[] = [];
  for (const p of pending) {
    const later = p.sectionId ? laterReady(items, p.sectionId) : [];
    if (editor.insertSection(sectionMarkdown(p), later)) done.push({ id: p.id, outcome: "ACCEPTED" });
  }
  if (done.length) await saveWithResolve(id, done);
}

/** Stop: cancel the turn, drop the preview. Nothing unfinished enters the page. */
export async function stopRun(id: string) {
  const r = get(id);
  r.seq++;
  r.abort?.abort();
  r.abort = null;
  pageEditor(id)?.job.clear();
  set(id, { phase: "paused", reason: "stopped", stage: null, current: null, waitUntil: null });
  await api.post(`/api/pages/${id}/ai/stop`, {}).catch(() => undefined);
}

/** Starts (or continues) writing the page with this provider. Ignored while a run is going. */
export async function startRun(id: string, provider: ProviderDto): Promise<void> {
  const r = get(id);
  if (isRunning(r.state)) return;
  const seq = ++r.seq;
  const abort = new AbortController();
  r.abort = abort;
  const live = () => r.seq === seq && !abort.signal.aborted;
  set(id, { ...IDLE, phase: "planning", written: 0 });

  const pause = (reason: string) => {
    if (r.seq !== seq) return;
    pageEditor(id)?.job.clear();
    set(id, { phase: "paused", reason, stage: null, current: null, waitUntil: null });
  };

  /** A failed turn outcome: true = go on with the next item, false = the run ended. */
  const handleFailure = async (out: Extract<TaskOutcome, { ok: false }>): Promise<"retry" | "next" | "end"> => {
    if (out.code === "CANCELLED") {
      if (live()) pause("stopped");
      return "end";
    }
    if (out.status === 409) {
      set(id, { phase: "otherTab", stage: null, current: null });
      pageEditor(id)?.job.clear();
      return "end";
    }
    if (out.status === 429) {
      const secs = Number(out.details?.retryAfterSeconds) || 10;
      if (secs > MAX_WAIT_S) {
        pause("RATE_LIMITED");
        return "end";
      }
      set(id, { phase: "waiting", waitUntil: Date.now() + secs * 1000 });
      await sleep(secs * 1000, abort.signal);
      if (!live()) return "end";
      set(id, { phase: "writing", waitUntil: null });
      return "retry";
    }
    if (out.code === "STREAM_INTERRUPTED" && out.turnId) {
      const turn = await api.get<TurnDto>(`/api/harness/turns/${out.turnId}`).catch(() => null);
      if (turn?.status === "COMPLETED") return "next"; // the section waits as a pending proposal; applied below
      pause("STREAM_INTERRUPTED");
      return "end";
    }
    pause(out.code || "FAILED");
    return "end";
  };

  try {
    let page = await read(id);
    setPageMeta(id, page);
    if (!live()) return;

    // 1. The outline.
    if (page.writing && !page.writing.plan.single && page.writing.items.length === 0) {
      for (;;) {
        const out = await runTask(
          { task: "PAGE_OUTLINE", providerId: provider.id, target: { type: "PAGE", id }, taskInput: {} },
          provider,
          { signal: abort.signal, onTurn: (t) => (r.turnId = t), onProgress: (p) => progress(id, p.stage, p.detail) },
        );
        if (!live()) return;
        if (!out.ok) {
          const next = await handleFailure(out);
          if (next === "retry") continue;
          if (next === "end") return;
          page = await read(id);
          break;
        }
        const res = out.result;
        if (res.status !== "COMPLETED") {
          if (res.status === "BLOCKED") set(id, { phase: "blocked", notice: res.notice, stage: null });
          else if (res.status === "CANCELLED") pause("stopped");
          else set(id, { phase: "outlineFailed", stage: null });
          return;
        }
        const data = res.data as { writing: PageWriting };
        page = { ...page, writing: data.writing };
        setPageMeta(id, page);
        if (data.writing.title && pageNow(id)?.page.titleSource !== "USER") setAiTitle(id, data.writing.title);
        break;
      }
    }

    // 2–3. One section at a time, re-reading the plan before each (it may have been edited).
    const groupId = crypto.randomUUID();
    set(id, { phase: "writing" });
    for (;;) {
      if (!live()) return;
      const editor = pageEditor(id);
      if (!editor) return pause("closed");
      await flushPage(id);
      page = await read(id);
      setPageMeta(id, page);
      await applyPendingNow(id);
      const items = page.writing?.items ?? [];
      const item = items.find((x) => x.status === "EMPTY");
      if (!item) break;
      const later = laterReady(items, item.id);
      const beforeChars = (await limitsBefore(provider)) ?? 2000;
      const slot = editor.sectionSlot(later, beforeChars);
      set(id, { current: item.id, stage: null, queuePos: null });
      if (!editor.job.start(slot.anchor, item.title)) editor.job.start({ kind: "END" }, item.title);

      let out: TaskOutcome;
      for (;;) {
        out = await runTask(
          {
            task: "PAGE_SECTION",
            providerId: provider.id,
            target: { type: "PAGE", id },
            taskInput: { sectionId: item.id, before: slot.before, groupId },
          },
          provider,
          {
            signal: abort.signal,
            onTurn: (t) => (r.turnId = t),
            onDraft: (text) => pageEditor(id)?.job.draft(text),
            onRetry: () => {
              pageEditor(id)?.job.draft("");
              set(id, { stage: "fixing" });
            },
            onProgress: (p) => progress(id, p.stage, p.detail),
          },
        );
        if (out.ok) break;
        const next = await handleFailure(out);
        if (next === "retry") continue;
        if (next === "end") return;
        break;
      }
      if (!live()) return;
      const ed = pageEditor(id);
      ed?.job.clear();
      if (!out.ok) continue; // a lost stream whose turn finished: applied from the pending proposal on the next pass

      const res = out.result;
      if (res.status === "BLOCKED") {
        set(id, { phase: "blocked", notice: res.notice, stage: null, current: null });
        return;
      }
      if (res.status === "CANCELLED") return pause("stopped");
      if (res.status !== "COMPLETED") continue; // FAILED: the item is marked FAILED by the server; go on
      const data = res.data as { proposal: PageProposalDto | null; writing: PageWriting | null };
      if (res.notice) set(id, { notice: res.notice });
      if (data.writing) setPageMeta(id, { ...page, writing: data.writing });
      const p = data.proposal;
      if (!p) continue;
      if (!ed) return pause("closed"); // stays PENDING; inserted when the page opens
      // The finished text goes in as exactly what the server returned, in one transaction, then one save.
      const laterNow = laterReady(data.writing?.items ?? items, item.id);
      if (!ed.insertSection(sectionMarkdown(p), laterNow)) return pause("INSERT_FAILED");
      if (page.writing?.plan.single && p.title && pageNow(id)?.page.titleSource !== "USER") setAiTitle(id, p.title);
      const ok = await saveWithResolve(id, [{ id: p.id, outcome: "ACCEPTED" }]);
      if (!ok) return pause("SAVE_FAILED");
      set(id, { written: get(id).state.written + 1, stage: null });
    }

    // 4. Finish.
    await flushPage(id);
    await api.post(`/api/pages/${id}/versions`, { reason: "AI_WRITE" }).catch(() => undefined);
    const fresh = await read(id).catch(() => null);
    if (fresh) setPageMeta(id, fresh);
    if (live()) set(id, { phase: "done", current: null, stage: null });
  } catch (e) {
    if (!live()) return;
    if (e instanceof ApiError && e.status === 404) return pause("DELETED");
    pause(e instanceof ApiError ? e.code : "FAILED");
  } finally {
    if (r.seq === seq) r.abort = null;
  }
}

async function applyPendingNow(id: string) {
  // Same as applyPending, but allowed while this run holds the page.
  const r = get(id);
  const prev = r.state;
  r.state = { ...prev, phase: "idle" };
  try {
    await applyPending(id);
  } finally {
    r.state = { ...r.state, phase: prev.phase };
  }
}

function progress(id: string, stage?: string, detail?: string) {
  if (stage === "QUEUED") set(id, { stage: "queued", queuePos: Number(detail) || null });
  else if (stage === "GENERATING") set(id, { stage: get(id).state.stage === "fixing" ? "fixing" : null, queuePos: null });
}

let limitsCache: { key: string; before: number | null } | null = null;
async function limitsBefore(provider: ProviderDto): Promise<number | null> {
  if (limitsCache?.key === provider.id) return limitsCache.before;
  const l = await api.get<{ ai: { beforeChars: number } | null }>(`/api/pages/limits?providerId=${provider.id}`).catch(() => null);
  limitsCache = { key: provider.id, before: l?.ai?.beforeChars ?? null };
  return limitsCache.before;
}
