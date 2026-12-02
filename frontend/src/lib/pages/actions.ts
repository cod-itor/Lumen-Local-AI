"use client";

import { useSyncExternalStore } from "react";
import { api, ApiError } from "@/lib/api";
import { runTask, type TaskOutcome } from "@/lib/harness/runTask";
import type { PageDto, PageInstruction, PageLimits, PageOp, PageProposalDto, PageTone, ProviderDto, TurnResult } from "@/types/api";
import { flushPage, pageEditor, pageNow, saveWithResolve, setPageMeta } from "./store";
import { ANCHOR_CONTEXT, type PageEditorHandle, type PagePart, type PageParts } from "./types";

/**
 * Ask Lumen (ticket s3-frontend-ask-lumen): one action = one group (`groupId`). The text is cut into parts by the
 * editor; parts run one after another and each result is shown as soon as it arrives. Every result is a proposal the
 * person accepts or rejects (rule R1); accepting changes the editor text and saves it with `resolve` in one PATCH.
 * Module-level per page id, so the menu, the bar and the shortcuts agree.
 */

/** `{ at }`: that position in `editor.sections()`; `"page"`: every section (a chat instruction for the whole page). */
export type AskScope = "selection" | "section" | "page" | { at: number };

export type AskRequest = (
  | { kind: "EDIT"; op: PageOp; tone?: PageTone; instruction?: string; scope: AskScope }
  | { kind: "TRANSLATE"; target: "EN" | "KM"; scope: AskScope }
  | { kind: "CONTINUE" }
  /** `laterTitles`: placed before the first of these headings (else at the end), not at the caret (chat instructions). */
  | { kind: "ADD_SECTION"; about: string; title?: string; laterTitles?: string[] }
) & { /** The chat message that asked for it (chat instructions). */ messageId?: string };

export type AskError =
  | "review" | "busy" | "aiDown" | "noModel" | "translationOff" | "rateLimited" | "tooBigPage"
  | "tooMuch" | "noCodeOrTables" | "empty" | "generic";

export interface AskState {
  running: { label: string; part: number; total: number } | null;
  groupId: string | null;
  /** Placed PENDING proposals of the current group, in the order they arrived. */
  pending: PageProposalDto[];
  /** Proposals that could not be placed (STALE): "Could not place". */
  stale: PageProposalDto[];
  /** Parts of the last action that came back unchanged. */
  unchanged: number;
  /** A refusal before the model ran (page_limit), a guard refusal, or a turn notice: plain text, shown once. */
  note: string | null;
  error: { code: AskError; n?: number } | null;
  focus: string | null;
}

const EMPTY: AskState = { running: null, groupId: null, pending: [], stale: [], unchanged: 0, note: null, error: null, focus: null };

type Retry = { req: AskRequest; part: PagePart | null; index: number; total: number; groupId: string };
type Entry = { state: AskState; abort: AbortController | null; retry: Map<string, Retry>; placed: boolean };
const entries = new Map<string, Entry>();
const subs = new Map<string, Set<() => void>>();

function get(id: string): Entry {
  let e = entries.get(id);
  if (!e) entries.set(id, (e = { state: EMPTY, abort: null, retry: new Map(), placed: false }));
  return e;
}
function set(id: string, patch: Partial<AskState>) {
  const e = get(id);
  e.state = { ...e.state, ...patch };
  subs.get(id)?.forEach((f) => f());
}

export function useAsk(id: string): AskState {
  return useSyncExternalStore(
    (f) => {
      let s = subs.get(id);
      if (!s) subs.set(id, (s = new Set()));
      s.add(f);
      return () => s.delete(f);
    },
    () => entries.get(id)?.state ?? EMPTY,
    () => EMPTY,
  );
}
export const askNow = (id: string): AskState => entries.get(id)?.state ?? EMPTY;
export const canRetry = (pageId: string, proposalId: string) => get(pageId).retry.has(proposalId);
export const clearAskNote = (id: string) => set(id, { note: null, error: null, unchanged: 0 });

let limitsCache: { key: string; at: number; value: PageLimits | null } | null = null;
export async function aiLimits(providerId: string): Promise<PageLimits["ai"]> {
  if (limitsCache && limitsCache.key === providerId && Date.now() - limitsCache.at < 60_000) return limitsCache.value?.ai ?? null;
  const value = await api.get<PageLimits>(`/api/pages/limits?providerId=${providerId}`).catch(() => null);
  limitsCache = { key: providerId, at: Date.now(), value };
  return value?.ai ?? null;
}

const sortByPart = (a: PageProposalDto, b: PageProposalDto) => (a.part?.index ?? 0) - (b.part?.index ?? 0) || a.createdAt.localeCompare(b.createdAt);

/** A new proposal from the server: placed in the editor, or listed under "Could not place" (and marked STALE). */
async function place(id: string, raw: PageProposalDto) {
  // A new section (Add a section…) carries its heading in `title`: it is shown and inserted with it.
  const p = raw.kind === "SECTION" && raw.title ? { ...raw, text: `## ${raw.title}\n\n${raw.text.trim()}` } : raw;
  const editor = pageEditor(id);
  const s = get(id).state;
  if (editor && editor.proposals.show(p) === "PLACED") {
    set(id, { pending: [...s.pending.filter((x) => x.id !== p.id), p].sort(sortByPart) });
    return;
  }
  set(id, { stale: [...s.stale.filter((x) => x.id !== p.id), { ...p, status: "STALE" }] });
  await saveWithResolve(id, [{ id: p.id, outcome: "STALE" }]);
}

/**
 * After the page opened (reload, other tab): PENDING proposals that are not auto-accept sections are placed only when
 * their prefix + quote + suffix is found exactly once; the others are sent as STALE. STALE ones are listed. Once per open.
 */
export async function placeStored(id: string) {
  const e = get(id);
  const now = pageNow(id);
  if (e.placed || !now || !pageEditor(id)) return;
  e.placed = true;
  const mine = now.page.proposals.filter((p) => !p.autoAccept);
  const stale = mine.filter((p) => p.status === "STALE");
  set(id, { stale, groupId: mine.find((p) => p.status === "PENDING")?.groupId ?? null });
  for (const p of mine.filter((x) => x.status === "PENDING").sort(sortByPart)) await place(id, p);
}

/** The page closed: its placed proposals are drawn again from the server next time. */
export function forgetAsk(id: string) {
  const e = entries.get(id);
  if (!e) return;
  e.abort?.abort();
  entries.delete(id);
}

const failure = (out: Extract<TaskOutcome, { ok: false }>): AskState["error"] => {
  if (out.status === 409) return { code: out.details?.currentState === "REVIEW" ? "review" : "busy" };
  if (out.status === 429) return { code: "rateLimited" };
  if (out.status === 413) return { code: "tooBigPage" };
  if (out.code === "FEATURE_UNAVAILABLE" || out.code === "AI_SERVICE_UNAVAILABLE" || out.code === "MODEL_UNAVAILABLE") return { code: "aiDown" };
  return { code: "generic" };
};

/** Runs an Ask Lumen action. Resolves when every part has run (or the action stopped). */
export async function runAsk(id: string, provider: ProviderDto, req: AskRequest, label: string, group?: string): Promise<void> {
  const e = get(id);
  if (e.state.running) return;
  if (e.state.pending.length) return set(id, { error: { code: "review" } });
  const editor = pageEditor(id);
  if (!editor) return;
  set(id, { note: null, error: null, unchanged: 0 });

  const ai = await aiLimits(provider.id);
  if (!ai) return set(id, { error: { code: "aiDown" } });

  // The parts, taken from the text as it is now (before the save, which does not change it).
  let parts: (PagePart | null)[] = [null];
  if (req.kind === "EDIT" || req.kind === "TRANSLATE") {
    const cur = req.scope === "section" ? editor.cursorSection() : null;
    const scopes: ("selection" | number)[] =
      req.scope === "selection" ? ["selection"]
      : req.scope === "section" ? (cur === null ? [] : [cur])
      : req.scope === "page" ? editor.sections().map((_, i) => i)
      : [req.scope.at];
    const all: PagePart[] = [];
    let fail: Extract<PageParts, { ok: false }> | null = null;
    for (const s of scopes) {
      const r = editor.sectionParts(s, ai.partChars);
      if (r.ok) all.push(...r.parts);
      // The whole page: a section of only code or tables is left as it is; one that is too big stops the action.
      else if (scopes.length === 1 || r.reason === "tooBig") fail = fail ?? r;
    }
    if (!all.length && !fail) fail = { ok: false, reason: "empty" };
    if (fail && (scopes.length === 1 || fail.reason === "tooBig" || !all.length)) {
      const code = fail.reason === "tooBig" ? "tooMuch" : fail.reason === "onlyCodeOrTables" ? "noCodeOrTables" : "empty";
      return set(id, { error: { code, n: fail.cap ? Math.round(fail.cap / 6) : undefined } });
    }
    const custom = req.kind === "EDIT" && req.op === "CUSTOM";
    if (all.length > ai.maxParts || (custom && all.length > 1)) {
      return set(id, { error: { code: "tooMuch", n: Math.round(((custom ? 1 : ai.maxParts) * ai.partChars.EN) / 6) } });
    }
    parts = all;
  }

  await flushPage(id).catch(() => undefined);
  const groupId = group ?? crypto.randomUUID();
  set(id, { groupId });
  await runParts(id, provider, req, label, parts, 0, groupId, ai.beforeChars);
}

/** Sections as the AI service counts them: text before the first `## ` is 0, the first heading is always 1. */
function aiOffset(editor: PageEditorHandle): number {
  const s = editor.sections();
  return s.length > 0 && s[0].index === 0 && s[0].title === "" ? 0 : 1;
}

/** The `page` fields of a chat message in EDIT mode, from the docked editor (null when it is not open here). */
export function pageLinkFields(id: string): { hasSelection: boolean; cursorSection: number | null } | null {
  const editor = pageEditor(id);
  if (!editor) return null;
  const cur = editor.cursorSection();
  return { hasSelection: !editor.getSelection().empty, cursorSection: cur === null ? null : cur + aiOffset(editor) };
}

export type InstructionError = "notOpen" | "targetGone" | "noSelection";

/**
 * A chat instruction (`meta.page.action = INSTRUCT`) run on the docked page as one Ask Lumen action with the message's
 * `groupId` and `messageId`. A section is found by its index and checked by its title (the page may have changed since
 * the chat read it); when the title moved, the section with that exact title is used. Nothing runs on a guess.
 */
export async function runInstruction(
  id: string,
  provider: ProviderDto,
  ins: PageInstruction,
  ids: { groupId?: string; messageId: string },
  label: string,
): Promise<InstructionError | null> {
  const editor = pageEditor(id);
  if (!editor) return "notOpen";
  const t = ins.target;
  const secs = editor.sections();
  const off = aiOffset(editor);
  const at = (): number | null => {
    if (typeof t.sectionIndex !== "number") return null;
    const pos = t.sectionIndex - off;
    const want = (t.sectionTitle ?? "").trim();
    if (secs[pos] && secs[pos].title.trim() === want) return pos;
    if (!want) return null;
    const byTitle = secs.findIndex((s) => s.title.trim() === want);
    return byTitle >= 0 ? byTitle : null;
  };
  let scope: AskScope = "selection";
  if (t.scope === "SELECTION") {
    if (editor.getSelection().empty) return "noSelection";
  } else if (t.scope === "PAGE") scope = "page";
  else if (t.scope === "SECTION") {
    const pos = at();
    if (pos === null) return "targetGone";
    scope = { at: pos };
  }
  const base = { messageId: ids.messageId };
  let req: AskRequest;
  if (ins.runs === "TRANSLATE") req = { ...base, kind: "TRANSLATE", target: t.translateTo ?? "KM", scope };
  else if (ins.runs === "PAGE_CONTINUE") req = { ...base, kind: "CONTINUE" };
  else if (ins.runs === "PAGE_SECTION") {
    // After section `afterSection` (END: at the end): placed before the heading of the next section.
    const after = t.afterSection ?? "END";
    const laterTitles = after === "END" ? [] : secs.slice(Math.max(0, after - off + 1)).map((s) => s.title).filter(Boolean);
    req = { ...base, kind: "ADD_SECTION", about: ins.text.slice(0, 500), title: t.newTitle?.slice(0, 120) || undefined, laterTitles };
  } else {
    const op = ins.op as PageOp;
    req = { ...base, kind: "EDIT", op, scope, ...(ins.tone ? { tone: ins.tone } : {}), ...(op === "CUSTOM" ? { instruction: ins.text } : {}) };
  }
  await runAsk(id, provider, req, label, ids.groupId);
  return null;
}

/** Try again: reject this proposal, then run the same part again with the same group and part index (rule R3). */
export async function retryProposal(id: string, provider: ProviderDto, proposalId: string, label: string) {
  const e = get(id);
  const r = e.retry.get(proposalId);
  if (!r || e.state.running) return;
  await reject(id, proposalId);
  const ai = await aiLimits(provider.id);
  await runParts(id, provider, r.req, label, [r.part], r.index, r.groupId, ai?.beforeChars ?? 2000, r.total);
}

async function runParts(
  id: string,
  provider: ProviderDto,
  req: AskRequest,
  label: string,
  parts: (PagePart | null)[],
  firstIndex: number,
  groupId: string,
  beforeChars: number,
  totalOverride?: number,
) {
  const e = get(id);
  const abort = new AbortController();
  e.abort = abort;
  const total = totalOverride ?? parts.length;
  try {
    for (let i = 0; i < parts.length; i++) {
      if (abort.signal.aborted) return;
      const editor = pageEditor(id);
      if (!editor) return;
      const part = parts[i];
      const index = firstIndex + i;
      // part.index counts from 1 (API: total 1-12, index 1 to total).
      const partField = total > 1 ? { index: index + 1, total } : undefined;
      set(id, { running: { label, part: index + 1, total } });

      // The target and its lock.
      const sel = editor.getSelection();
      // Continue / Add a section: the caret, or the end of a selection.
      const a0 = sel.anchor;
      const slot = req.kind === "ADD_SECTION" && req.laterTitles ? editor.sectionSlot(req.laterTitles, Math.min(2000, beforeChars)) : null;
      const anchor = part?.anchor ?? slot?.anchor ?? (a0.kind === "RANGE" ? { kind: "CURSOR" as const, prefix: (a0.prefix + a0.quote).slice(-ANCHOR_CONTEXT), suffix: a0.suffix } : a0);
      const mid = req.messageId ? { messageId: req.messageId } : {};
      editor.job.start(anchor, label);

      let proposal: PageProposalDto | null = null;
      let none = false;
      if (req.kind === "TRANSLATE") {
        try {
          proposal = await api.post<PageProposalDto>(`/api/pages/${id}/translate`, { text: part!.markdown, target: req.target, anchor, groupId, part: partField });
        } catch (err) {
          editor.job.clear();
          const a = err instanceof ApiError ? err : null;
          if (a?.code === "FEATURE_UNAVAILABLE") return set(id, { error: { code: "translationOff" } });
          if (a?.status === 409) return set(id, { error: { code: a.details?.currentState === "REVIEW" ? "review" : "busy" } });
          if (a?.status === 429) return set(id, { error: { code: "rateLimited" } });
          if (a?.status === 413) return set(id, { error: { code: "tooMuch" } });
          return set(id, { error: { code: "generic" } });
        }
      } else {
        const taskInput =
          req.kind === "EDIT"
            ? {
                op: req.op,
                ...(req.tone ? { tone: req.tone } : {}),
                ...(req.instruction ? { instruction: req.instruction } : {}),
                text: part!.markdown,
                before: part!.before,
                after: part!.after,
                sectionHeading: part!.sectionHeading ?? undefined,
                anchor,
                ...(partField ? { part: partField } : {}),
                groupId,
                ...mid,
              }
            : req.kind === "CONTINUE"
              ? { before: sel.before.slice(-Math.min(2000, beforeChars)), nextHeading: sel.nextHeading ?? undefined, sectionHeading: sel.sectionHeading ?? undefined, anchor, groupId, ...mid }
              : {
                  section: { about: req.about, ...(req.title ? { title: req.title } : {}) },
                  anchor,
                  before: (slot?.before ?? sel.before).slice(-Math.min(2000, beforeChars)),
                  groupId,
                  ...mid,
                };
        if (req.kind === "CONTINUE" && !taskInput.before.trim()) {
          editor.job.clear();
          return set(id, { error: { code: "empty" } });
        }
        const out = await runTask(
          { task: req.kind === "EDIT" ? "PAGE_EDIT" : req.kind === "CONTINUE" ? "PAGE_CONTINUE" : "PAGE_SECTION", providerId: provider.id, target: { type: "PAGE", id }, taskInput },
          provider,
          {
            signal: abort.signal,
            onDraft: (t) => pageEditor(id)?.job.draft(t),
            onRetry: () => pageEditor(id)?.job.draft(""),
          },
        );
        pageEditor(id)?.job.clear();
        if (!out.ok) {
          if (out.code === "CANCELLED") return;
          // A refusal before the model ran (page_limit) or a guard refusal: its fixed text, as a plain note.
          if (out.code === "GUARD_BLOCKED") return set(id, { note: out.message || null });
          if (out.code === "STREAM_INTERRUPTED") {
            await resync(id);
            return;
          }
          return set(id, { error: failure(out) });
        }
        const res: TurnResult = out.result;
        if (res.status === "BLOCKED") return set(id, { note: res.notice });
        if (res.status === "CANCELLED") return;
        if (res.status !== "COMPLETED") {
          set(id, { error: { code: "generic" } });
          continue;
        }
        if (res.notice) set(id, { note: res.notice });
        const data = res.data as { proposal: PageProposalDto | null; unchanged: boolean };
        proposal = data.proposal;
        none = data.unchanged || !proposal;
      }
      pageEditor(id)?.job.clear();
      if (none || !proposal) {
        set(id, { unchanged: get(id).state.unchanged + 1 });
        continue;
      }
      e.retry.set(proposal.id, { req, part, index, total, groupId });
      await place(id, proposal);
      if (!get(id).state.focus) set(id, { focus: proposal.id });
    }
  } finally {
    if (e.abort === abort) e.abort = null;
    pageEditor(id)?.job.clear();
    set(id, { running: null });
  }
}

/** A lost stream: the server may have finished the turn; read the page and place what is pending. */
async function resync(id: string) {
  const page = await api.get<PageDto>(`/api/pages/${id}`).catch(() => null);
  if (!page) return set(id, { error: { code: "generic" } });
  setPageMeta(id, page);
  const known = new Set([...get(id).state.pending, ...get(id).state.stale].map((p) => p.id));
  for (const p of page.proposals.filter((x) => !x.autoAccept && x.status === "PENDING" && !known.has(x.id))) await place(id, p);
}

/** Stop (Cmd+. or the Stop button): nothing unfinished enters the page. */
export async function stopAsk(id: string) {
  const e = get(id);
  if (!e.state.running) return;
  e.abort?.abort();
  pageEditor(id)?.job.clear();
  set(id, { running: null });
  await api.post(`/api/pages/${id}/ai/stop`, {}).catch(() => undefined);
}

const drop = (id: string, ids: string[]) => {
  const s = get(id).state;
  const pending = s.pending.filter((p) => !ids.includes(p.id));
  ids.forEach((x) => get(id).retry.delete(x));
  set(id, {
    pending,
    stale: s.stale.filter((p) => !ids.includes(p.id)),
    focus: s.focus && ids.includes(s.focus) ? (pending[0]?.id ?? null) : s.focus,
    groupId: pending.length ? s.groupId : null,
  });
};

/** Accept: the editor text changes first (one undo step each), then one save with every outcome. */
export async function accept(id: string, ids: string[]): Promise<boolean> {
  const editor = pageEditor(id);
  if (!editor) return false;
  const order = editor.proposals.order();
  const sorted = [...ids].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const done: { id: string; outcome: "ACCEPTED" | "STALE" }[] = [];
  const failed: PageProposalDto[] = [];
  for (const pid of sorted) {
    if (editor.proposals.accept(pid)) done.push({ id: pid, outcome: "ACCEPTED" });
    else {
      editor.proposals.reject(pid);
      const p = get(id).state.pending.find((x) => x.id === pid);
      if (p) failed.push({ ...p, status: "STALE" });
      done.push({ id: pid, outcome: "STALE" });
    }
  }
  drop(id, sorted);
  if (failed.length) set(id, { stale: [...get(id).state.stale, ...failed] });
  return saveWithResolve(id, done);
}

export async function reject(id: string, ids: string | string[]): Promise<boolean> {
  const list = Array.isArray(ids) ? ids : [ids];
  const editor = pageEditor(id);
  list.forEach((x) => editor?.proposals.reject(x));
  drop(id, list);
  return saveWithResolve(id, list.map((x) => ({ id: x, outcome: "REJECTED" as const })));
}

/** "Could not place" → Insert at cursor: the text goes in at the caret (the person's own edit), the proposal is closed. */
export async function insertStale(id: string, proposalId: string) {
  const p = get(id).state.stale.find((x) => x.id === proposalId);
  const editor = pageEditor(id);
  if (!p || !editor) return;
  editor.insertAtCursor(p.text);
  drop(id, [proposalId]);
  await saveWithResolve(id, [{ id: proposalId, outcome: "REJECTED" }]);
}

export async function discardStale(id: string, proposalId: string) {
  drop(id, [proposalId]);
  await saveWithResolve(id, [{ id: proposalId, outcome: "REJECTED" }]);
}

/** Next / previous suggestion (Alt+] / Alt+[), in document order. */
export function focusStep(id: string, step: 1 | -1) {
  const editor = pageEditor(id);
  const order = editor?.proposals.order() ?? [];
  if (!order.length) return;
  const cur = order.indexOf(get(id).state.focus ?? "");
  const next = order[(cur + step + order.length) % order.length];
  set(id, { focus: next });
  editor?.proposals.focus(next);
}
export function focusProposal(id: string, proposalId: string) {
  set(id, { focus: proposalId });
  pageEditor(id)?.proposals.focus(proposalId);
}
