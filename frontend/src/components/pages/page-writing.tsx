"use client";

import { useEffect, useState } from "react";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { api, ApiError } from "@/lib/api";
import { applyPending, isRunning, pendingItems, startRun, stopRun, takeRunRequest, useRun } from "@/lib/pages/runner";
import { setPageMeta, type PageState } from "@/lib/pages/store";
import type { PageEditorHandle } from "@/lib/pages/types";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import type { OutlineItem, PageDto } from "@/types/api";

/**
 * Lumen writing a page (FRONTEND.md §12.6): the status strip with Stop, the outline card, the end lines and
 * "Continue writing". Starts a run only when the chat asked for one (never by itself after a reload).
 */
export function PageWriting({ pageId, st, editor }: { pageId: string; st: PageState; editor: PageEditorHandle | null }) {
  const m = useMessages().pages.writing;
  const { provider } = useSession();
  const run = useRun(pageId);
  const writing = st.page?.writing ?? null;
  const items = writing?.items ?? [];
  const left = pendingItems(writing);
  const running = isRunning(run);
  const ready = st.mode === "ready" && !!editor && !st.otherTab && !st.conflict;

  // Opened with a request from the chat: start. Otherwise insert sections finished while the page was closed.
  useEffect(() => {
    if (!ready) return;
    if (provider && takeRunRequest(pageId)) void startRun(pageId, provider);
    else void applyPending(pageId);
  }, [ready, pageId, provider]);

  // Seconds left of a 429 wait.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (run.phase !== "waiting") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [run.phase]);

  if (!writing && run.phase === "idle") {
    // A blank page: "Write with Lumen" (POST /writing, then the same run as a chat request).
    const empty = ready && (st.page?.wordCount ?? 0) === 0 && !st.dirty;
    return empty && provider ? <WriteWithLumen pageId={pageId} onStart={() => void startRun(pageId, provider)} /> : null;
  }

  const total = items.filter((i) => i.status !== "SKIPPED").length;
  const doneCount = items.filter((i) => i.status === "READY").length;
  const current = items.find((i) => i.id === run.current) ?? null;
  const index = current ? items.filter((i) => i.status !== "SKIPPED").indexOf(current) + 1 : 0;

  let text = "";
  if (run.phase === "planning") text = m.planning;
  else if (run.phase === "waiting") text = format(m.rateLimit, { n: Math.max(0, Math.ceil(((run.waitUntil ?? now) - now) / 1000)) });
  else if (run.stage === "queued") text = format(m.queued, { n: run.queuePos ?? 1 });
  else if (run.stage === "fixing") text = m.fixing;
  else if (current) text = format(m.section, { n: index, total, title: current.title });
  else if (running) text = m.planning;

  const cont = () => provider && void startRun(pageId, provider);

  return (
    <div className="flex flex-col gap-2.5">
      {running && (
        <div role="status" aria-live="polite" className="flex h-8 items-center gap-2 self-start rounded-full bg-brand-blue-soft px-3 text-[12.5px] text-foreground">
          <span className="inline-flex gap-[3px]" aria-hidden>
            <i className="size-1 animate-pulse rounded-full bg-foreground/60" />
            <i className="size-1 animate-pulse rounded-full bg-foreground/60 [animation-delay:150ms]" />
            <i className="size-1 animate-pulse rounded-full bg-foreground/60 [animation-delay:300ms]" />
          </span>
          <span className="max-w-[46ch] truncate">{text}</span>
          <button type="button" onClick={() => void stopRun(pageId)} className="ml-1 rounded-full px-2 py-0.5 font-medium hover:bg-foreground/10">
            {m.stop}
          </button>
        </div>
      )}
      {run.phase === "otherTab" && <Line>{m.otherTab}</Line>}
      {run.phase === "blocked" && run.notice && <Line>{run.notice}</Line>}
      {run.phase === "outlineFailed" && (
        <Line>
          {m.outlineFailed}
          <TextButton onClick={() => void writingPatch(pageId, { useTemplate: true }).then(cont)}>{m.outlineTemplate}</TextButton>
          <TextButton onClick={cont}>{m.outlineRetry}</TextButton>
        </Line>
      )}
      {!running && run.phase !== "otherTab" && left.length > 0 && ready && (
        <Line>
          {run.phase === "paused" && run.reason === "stopped"
            ? format(m.stopped, { n: doneCount, total })
            : null}
          <TextButton strong onClick={cont} disabled={!provider}>
            {m.continue}
          </TextButton>
          <TextButton onClick={() => void writingPatch(pageId, { skip: left.map((i) => i.id) })}>{m.removeEmpty}</TextButton>
        </Line>
      )}
      {run.phase === "done" && <Line>{format(m.done, { n: doneCount, words: editor?.wordCount() ?? 0 })}</Line>}
      {items.length > 1 && <Outline pageId={pageId} items={items} current={run.current} locked={running} />}
      {doneCount > 0 && (
        <p className="text-[12.5px] text-muted-foreground">
          {m.draftNote} · {format(m.notChecked, { model: provider?.name ?? "" })}
        </p>
      )}
      {run.notice && run.phase !== "blocked" && <Line>{run.notice}</Line>}
    </div>
  );
}

async function writingPatch(pageId: string, body: Record<string, unknown>) {
  const page = await api.patch<PageDto>(`/api/pages/${pageId}/writing`, body).catch(() => null);
  if (page) setPageMeta(pageId, page);
}

function Outline({ pageId, items, current, locked }: { pageId: string; items: OutlineItem[]; current: string | null; locked: boolean }) {
  const m = useMessages().pages.writing;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const chip = (i: OutlineItem) =>
    i.id === current ? m.statusWriting : i.status === "READY" ? m.statusDone : i.status === "FAILED" ? m.statusFailed : i.status === "SKIPPED" ? m.statusSkipped : m.statusWaiting;
  return (
    <section aria-label={m.outlineTitle} className="glass rounded-[18px] p-4">
      <h2 className="text-[14px] font-semibold text-foreground">{m.outlineTitle}</h2>
      <p className="mt-0.5 text-[12.5px] text-muted-foreground">{m.outlineHint}</p>
      <ol className="mt-3 flex flex-col gap-1">
        {items.map((i, n) => {
          const open = i.status === "EMPTY" || i.status === "FAILED";
          const editable = open && !(locked && i.id === current);
          return (
            <li key={i.id} className={cn("flex min-h-8 items-center gap-2 text-[13.5px]", i.status === "SKIPPED" && "opacity-50")}>
              <span className="w-5 shrink-0 text-right text-muted-foreground tabular-nums">{n + 1}</span>
              {renaming === i.id ? (
                <form
                  className="flex-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const t = value.trim().slice(0, 120);
                    setRenaming(null);
                    if (t && t !== i.title) void writingPatch(pageId, { rename: [{ id: i.id, title: t }] });
                  }}
                >
                  <input
                    autoFocus
                    value={value}
                    maxLength={120}
                    onChange={(e) => setValue(e.target.value)}
                    onBlur={(e) => e.currentTarget.form?.requestSubmit()}
                    aria-label={m.outlineRename}
                    className="h-7 w-full rounded-[8px] border border-border bg-transparent px-2 outline-none focus:border-foreground/40"
                  />
                </form>
              ) : (
                <button
                  type="button"
                  disabled={!editable}
                  title={editable ? m.outlineRename : undefined}
                  onClick={() => {
                    setValue(i.title);
                    setRenaming(i.id);
                  }}
                  className={cn("min-w-0 flex-1 truncate text-left", editable ? "hover:underline" : "cursor-default", !open && "text-foreground")}
                >
                  {i.title}
                </button>
              )}
              <span
                className={cn(
                  "shrink-0 rounded-full px-2 py-0.5 text-[11.5px]",
                  i.id === current ? "bg-brand-blue-soft text-foreground" : "bg-foreground/[0.06] text-muted-foreground",
                )}
              >
                {chip(i)}
              </span>
              {editable && (
                <button type="button" onClick={() => void writingPatch(pageId, { skip: [i.id] })} className="shrink-0 rounded-full px-2 py-0.5 text-[12px] text-muted-foreground hover:bg-accent">
                  {m.outlineSkip}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Line({ children }: { children: React.ReactNode }) {
  return <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground">{children}</p>;
}

function TextButton({ children, onClick, strong, disabled }: { children: React.ReactNode; onClick: () => void; strong?: boolean; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={cn("rounded-full px-1.5 py-0.5 hover:bg-accent disabled:opacity-40", strong && "font-medium text-foreground")}>
      {children}
    </button>
  );
}

function WriteWithLumen({ pageId, onStart }: { pageId: string; onStart: () => void }) {
  const m = useMessages().pages;
  const [brief, setBrief] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const text = brief.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    try {
      const page = await api.post<PageDto>(`/api/pages/${pageId}/writing`, { brief: text.slice(0, 2000) });
      setPageMeta(pageId, page);
      onStart();
    } catch (e) {
      // A guard refusal carries its own text; anything else gets the general line.
      setError(e instanceof ApiError && e.code === "GUARD_BLOCKED" && e.message ? e.message : m.newPage.failed);
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="glass flex flex-col gap-2 rounded-[18px] p-4"
    >
      <span className="text-[14px] font-semibold text-foreground">{m.newPage.withAi}</span>
      <span className="text-[12.5px] text-muted-foreground">{m.newPage.withAiHint}</span>
      <div className="flex gap-2">
        <input
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          maxLength={2000}
          placeholder={m.newPage.withAiPlaceholder}
          aria-label={m.newPage.withAi}
          className="h-9 min-w-0 flex-1 rounded-[10px] border border-border bg-transparent px-2.5 text-[13.5px] text-foreground outline-none placeholder:text-placeholder focus:border-foreground/40"
        />
        <button type="submit" disabled={!brief.trim() || busy} className="bg-primary-fill shrink-0 rounded-full px-3.5 text-[13px] font-medium disabled:opacity-40">
          {busy ? m.newPage.creating : m.newPage.withAiStart}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-[12.5px] text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
