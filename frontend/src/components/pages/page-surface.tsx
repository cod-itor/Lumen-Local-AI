"use client";

import { DocumentCopyLine, DocumentCopyMenuItem } from "./document-copy";
import { ArrowLeft, Check, CloudOff, History, Maximize2, MoreHorizontal, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { format } from "@/i18n/messages";
import { useLocale, useMessages } from "@/i18n/provider";
import { api } from "@/lib/api";
import { DUR, EASE } from "@/lib/motion";
import { addPageRow } from "@/lib/pages/list-store";
import {
  deletePage,
  editHere,
  flushPage,
  keepMine,
  leavePage,
  needsLeavePrompt,
  onlineAgain,
  openPage,
  refreshIfStale,
  reloadPage,
  retrySave,
  setNotice,
  setTitle,
  setUntitledText,
  textOf,
  useOther,
  usePageState,
  wentOffline,
  type PageState,
} from "@/lib/pages/store";
import type { PageEditorHandle } from "@/lib/pages/types";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import type { PageDto } from "@/types/api";
import { DeletePageDialog } from "./page-dialogs";
import { PageEditor } from "./page-editor";
import { AskBubble, AskMenu, openAsk } from "./ask-menu";
import { PageToolbar } from "./page-toolbar";
import { AskHost, SuggestionsBar } from "./suggestions-bar";
import { ShortcutsDialog } from "./page-shortcuts";
import { HistoryView, undoRestore } from "./history-view";
import { takeImportLost } from "@/lib/pages/import";
import { useKhmerCopy } from "./khmer-copy";
import { downloadPage, pageMarkdown, printPage } from "@/lib/pages/export";
import { useAsk } from "@/lib/pages/actions";
import { isRunning, useRun } from "@/lib/pages/runner";
import { PageWriting } from "./page-writing";
import { relativeTime } from "./relative-time";

const DEMO = process.env.NEXT_PUBLIC_LUMEN_DEMO === "1";

/**
 * One page (FRONTEND.md §12.3): header, toolbar, banners, title and the paper. Alone at /pages/{id}, or `docked`
 * beside its chat (§12.2): the header then has Close and "Open full screen" instead of Back.
 */
export function PageSurface({
  pageId,
  fromChat,
  docked,
}: {
  pageId: string;
  fromChat: string | null;
  docked?: { onClose: () => void; fullHref: string };
}) {
  const m = useMessages().pages;
  const { me } = useSession();
  const userId = me?.user.id ?? null;
  const st = usePageState(pageId);
  const router = useRouter();
  const [editor, setEditor] = useState<PageEditorHandle | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [keys, setKeys] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [history, setHistory] = useState(false);
  // What an imported file could not bring along: shown once, on the page made from it.
  const [lost, setLost] = useState<string[] | null>(() => takeImportLost(pageId));
  const [restored, setRestored] = useState<"done" | "undoing" | "failed" | null>(null);
  const run = useRun(pageId);
  const ask = useAsk(pageId);
  const writingNow = isRunning(run) || !!ask.running;
  const pendingN = ask.pending.length;
  const khmer = useKhmerCopy(pageId, st.title.trim() || m.header.untitled, st.page, writingNow);
  const title = useRef<HTMLTextAreaElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  // Leaving History (Back to editing or a restore): focus goes back to the editor once it is shown again.
  const wasHistory = useRef(false);
  useEffect(() => {
    if (wasHistory.current && !history) editor?.focus();
    wasHistory.current = history;
  }, [history, editor]);
  useKeyboardInset(dock);

  useEffect(() => {
    if (userId) openPage(pageId, userId);
  }, [pageId, userId]);

  useEffect(() => setUntitledText(pageId, m.header.untitled), [pageId, m.header.untitled]);

  // Flush rules: tab hidden, page hidden, route change / unmount. Online again: one save. Focus: re-read a clean page.
  useEffect(() => {
    const hidden = () => document.visibilityState === "hidden" && void flushPage(pageId, true);
    const pagehide = () => void flushPage(pageId, true);
    const online = () => onlineAgain(pageId);
    const offline = () => wentOffline(pageId);
    const focus = () => refreshIfStale(pageId);
    const beforeunload = (e: BeforeUnloadEvent) => {
      if (needsLeavePrompt(pageId)) e.preventDefault();
    };
    const save = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void flushPage(pageId);
      }
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", pagehide);
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    window.addEventListener("focus", focus);
    window.addEventListener("beforeunload", beforeunload);
    window.addEventListener("keydown", save);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", pagehide);
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      window.removeEventListener("focus", focus);
      window.removeEventListener("beforeunload", beforeunload);
      window.removeEventListener("keydown", save);
      leavePage(pageId);
    };
  }, [pageId]);

  const back = fromChat ? `/chat/${fromChat}` : "/pages";
  const backLabel = fromChat ? m.nav.backToChat : m.nav.backToPages;
  const locked = st.mode !== "ready" || st.otherTab || !!st.conflict;
  const shownTitle = st.title.trim() || m.header.untitled;

  // Keep the textarea as tall as its text (titles wrap).
  useEffect(() => {
    const el = title.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, [st.title, st.mode]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(textOf(pageId));
    } catch {
      // clipboard blocked: nothing to do
    }
  };

  /** After a download, print or copy: what it did not include, or why it did not work (one line, closable). */
  const afterExport = (r: { unsaved: boolean } | { code: string }) => {
    const x = m.export;
    const parts: string[] = [];
    if ("code" in r) parts.push(r.code === "wordUnavailable" ? x.wordUnavailable : r.code === "notSaved" ? x.notSaved : x.failed);
    else {
      if (r.unsaved) parts.push(x.unsaved);
      if (pendingN) parts.push(pendingN === 1 ? x.pendingOne : format(x.pending, { n: pendingN }));
    }
    setExportNote(parts.join(" ") || null);
  };
  const download = async (f: "md" | "docx") => {
    const r = await downloadPage(pageId, f, shownTitle);
    afterExport(r.ok ? { unsaved: r.unsaved } : { code: r.code });
  };
  const print = async () => {
    if (!editor) return;
    afterExport(await printPage(pageId, shownTitle, (t) => editor.print(t)));
  };
  const copyMarkdown = async () => {
    await flushPage(pageId).catch(() => undefined);
    try {
      await navigator.clipboard.writeText(pageMarkdown(pageId, shownTitle));
      setExportNote(m.export.copied);
    } catch {
      setExportNote(m.export.failed);
    }
  };

  const duplicate = async () => {
    await flushPage(pageId);
    const page = await api.post<PageDto>("/api/pages", { copyOf: pageId });
    addPageRow(page);
    router.push(`/pages/${page.id}`);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header: Back · title · save state · menu */}
      <div className="flex h-14 shrink-0 items-center gap-1.5 pr-3 pl-1.5">
        {docked ? (
          <button type="button" onClick={docked.onClose} aria-label={m.header.close} title={m.header.close} className="flex size-8 items-center justify-center rounded-[10px] text-icon transition-colors hover:bg-accent">
            <X className="size-[18px]" />
          </button>
        ) : (
          <Link href={back} aria-label={backLabel} title={backLabel} className="flex size-8 items-center justify-center rounded-[10px] text-icon transition-colors hover:bg-accent">
            <ArrowLeft className="size-[18px]" />
          </Link>
        )}
        <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-muted-foreground">{st.mode === "ready" || st.mode === "deleted" ? shownTitle : ""}</span>
        {st.mode === "ready" && <SaveState st={st} onRetry={() => retrySave(pageId)} />}
        {st.otherTab && <span className="rounded-full bg-foreground/[0.06] px-2 py-0.5 text-[12px] text-muted-foreground">{m.header.readOnly}</span>}
        {docked && (
          <Link href={docked.fullHref} aria-label={m.header.expand} title={m.header.expand} className="flex size-8 items-center justify-center rounded-[10px] text-icon transition-colors hover:bg-accent">
            <Maximize2 className="size-[16px]" />
          </Link>
        )}
        {st.mode === "ready" && !st.otherTab && (
          <button
            type="button"
            aria-label={m.header.history}
            title={m.header.history}
            aria-pressed={history}
            onClick={() => setHistory((h) => !h)}
            className={cn("flex size-8 items-center justify-center rounded-[10px] text-icon transition-colors hover:bg-accent", history && "bg-accent")}
          >
            <History className="size-[17px]" />
          </button>
        )}
        {st.mode === "ready" && (
          <DropdownMenu>
            <DropdownMenuTrigger aria-label={m.header.menu} className="flex size-8 items-center justify-center rounded-[10px] text-icon transition-colors hover:bg-accent">
              <MoreHorizontal className="size-[18px]" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[180px]">
              <DropdownMenuItem onClick={() => void duplicate()}>{m.header.duplicate}</DropdownMenuItem>
              {st.page && <DocumentCopyMenuItem page={st.page} />}
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={writingNow} title={writingNow ? m.export.writing : undefined} onClick={() => void download("md")}>
                {m.export.downloadMd}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={writingNow || DEMO}
                title={DEMO ? m.importFile.demo : writingNow ? m.export.writing : undefined}
                onClick={() => void download("docx")}
              >
                {m.export.downloadWord}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={writingNow || !editor} title={writingNow ? m.export.writing : undefined} onClick={() => void print()}>
                {m.export.print}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={writingNow} onClick={() => void copyMarkdown()}>
                {m.export.copyMd}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={writingNow || khmer.running || !!khmer.off}
                title={khmer.off ?? (writingNow ? m.export.writing : undefined)}
                onClick={() => void khmer.start()}
              >
                {m.header.khmerCopy}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setKeys(true)}>{m.header.shortcuts}</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={st.otherTab} onClick={() => setDeleting(true)}>
                {m.header.delete}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto" data-page-scroll>
        {st.mode === "loading" && <PaperSkeleton />}
        {(st.mode === "notFound" || st.mode === "error") && (
          <Centered>
            <p className="text-[15px] text-foreground-secondary">{st.mode === "notFound" ? m.errors.notFound : m.errors.loadFailed}</p>
            {st.mode === "error" ? (
              <button type="button" onClick={() => reloadPage(pageId)} className="rounded-full border border-border px-3.5 py-1.5 text-[13px] hover:bg-accent">
                {m.list.tryAgain}
              </button>
            ) : (
              <Link href="/pages" className="rounded-full border border-border px-3.5 py-1.5 text-[13px] hover:bg-accent">
                {m.nav.backToPages}
              </Link>
            )}
          </Centered>
        )}
        {st.mode === "deleted" && (
          <Centered>
            <p className="text-[15px] text-foreground-secondary">{m.card.deleted}</p>
            <div className="flex gap-2">
              {st.orphan && <CopyButton onCopy={copy} />}
              <Link href="/pages" className="rounded-full border border-border px-3.5 py-1.5 text-[13px] hover:bg-accent">
                {m.nav.backToPages}
              </Link>
            </div>
          </Centered>
        )}
        {st.mode === "ready" && history && (
          <HistoryView
            pageId={pageId}
            title={shownTitle}
            onClose={() => setHistory(false)}
            onRestored={() => {
              setHistory(false);
              setRestored("done");
            }}
          />
        )}
        {st.mode === "ready" && (
          <div hidden={history}>
            {/* Toolbar: sticky under the header, centred over the paper. On a touch phone it is docked at the bottom, above
                the on-screen keyboard (visualViewport), with the suggestions bar above it (s5 phone rules). */}
            <div
              ref={dock}
              className="sticky top-0 z-10 flex flex-col items-center px-4 pt-0.5 max-md:pointer-coarse:fixed max-md:pointer-coarse:inset-x-0 max-md:pointer-coarse:top-auto max-md:pointer-coarse:bottom-[var(--lumen-kb,0px)] max-md:pointer-coarse:flex-col-reverse max-md:pointer-coarse:gap-1.5 max-md:pointer-coarse:px-2 max-md:pointer-coarse:pb-[max(8px,env(safe-area-inset-bottom))] max-md:pointer-coarse:bg-background max-md:pointer-coarse:pt-2 max-md:pointer-coarse:shadow-[0_-1px_0_var(--border)]"
            >
              <PageToolbar editor={editor} disabled={locked} onAsk={() => openAsk(pageId)} />
              <SuggestionsBar pageId={pageId} />
            </div>
            <AskHost pageId={pageId} editor={editor} st={st} />
            <AskMenu pageId={pageId} editor={locked ? null : editor} st={st} />
            <AskBubble pageId={pageId} editor={editor} hidden={locked} />
            <div className="mx-auto w-[min(760px,calc(100%-32px))] pt-3">
              <Banners st={st} pageId={pageId} onCopy={copy} />
              {khmer.ui}
              {lost && (
                <Banner onClose={() => setLost(null)}>
                  {m.importFile.lostTitle} {lost.map((k) => (m.importFile.lost as Record<string, string>)[k] ?? k).join(", ")}
                </Banner>
              )}
              {exportNote && <Banner onClose={() => setExportNote(null)}>{exportNote}</Banner>}
              {restored && (
                <Banner onClose={() => setRestored(null)}>
                  {restored === "failed" ? m.history.failed : m.history.restored}{" "}
                  {restored === "done" && (
                    <button
                      type="button"
                      className="font-medium text-foreground underline underline-offset-[3px]"
                      onClick={() => {
                        setRestored("undoing");
                        void undoRestore(pageId).then((ok) => setRestored(ok ? null : "failed"), () => setRestored("failed"));
                      }}
                    >
                      {m.history.undo}
                    </button>
                  )}
                </Banner>
              )}
              {st.page && <DocumentCopyLine page={st.page} />}
              <PageWriting pageId={pageId} st={st} editor={editor} />
            </div>
            <article className="mx-auto w-[min(760px,calc(100%-32px))] pt-9 pb-[120px] max-md:pointer-coarse:pb-[220px]">
              <textarea
                ref={title}
                rows={1}
                value={st.title}
                readOnly={locked}
                maxLength={200}
                aria-label={m.header.titleLabel}
                placeholder={m.header.titlePlaceholder}
                onChange={(e) => setTitle(pageId, e.target.value.replace(/\n/g, " "))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    editor?.tools.focusStart();
                  }
                }}
                className="mb-3 block w-full resize-none overflow-hidden bg-transparent text-[26px] leading-[34px] font-semibold tracking-[-0.4px] text-foreground outline-none placeholder:text-muted-foreground sm:text-[32px] sm:leading-[40px] sm:tracking-[-0.6px]"
              />
              <PageEditor
                key={pageId}
                pageId={pageId}
                title={shownTitle}
                readOnly={locked}
                maxBytes={st.page?.limits.maxContentBytes ?? 0}
                onReady={setEditor}
              />
            </article>
          </div>
        )}
      </div>

      <ConflictDialog st={st} pageId={pageId} editor={editor} />
      <ShortcutsDialog open={keys} onClose={() => setKeys(false)} />
      <DeletePageDialog
        open={deleting}
        title={shownTitle}
        hasChat={!!st.page?.chatId}
        onClose={() => setDeleting(false)}
        onConfirm={async () => {
          await deletePage(pageId);
          router.push("/pages");
        }}
      />
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="mx-auto flex w-[min(760px,calc(100%-32px))] flex-col items-start gap-3 pt-16">{children}</div>;
}

function PaperSkeleton() {
  return (
    <div aria-hidden className="mx-auto flex w-[min(760px,calc(100%-32px))] flex-col gap-3 pt-[68px]">
      <span className="mb-4 h-8 w-1/2 animate-pulse rounded-full bg-foreground/8" />
      <span className="h-3.5 w-[92%] animate-pulse rounded-full bg-foreground/8" />
      <span className="h-3.5 w-[84%] animate-pulse rounded-full bg-foreground/8" />
      <span className="h-3.5 w-[66%] animate-pulse rounded-full bg-foreground/8" />
    </div>
  );
}

function CopyButton({ onCopy }: { onCopy: () => Promise<void> }) {
  const m = useMessages().pages.save;
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => void onCopy().then(() => setDone(true))}
      className="bg-primary-fill rounded-full px-3.5 py-1.5 text-[13px] font-medium"
    >
      {done ? m.copied : m.copyMine}
    </button>
  );
}

/** Beside the title, never moving it: saving · saved (→ "Saved {time}" after 3 s) · offline · failed + Retry. */
function SaveState({ st, onRetry }: { st: PageState; onRetry: () => void }) {
  const m = useMessages().pages.save;
  const locale = useLocale();
  // "Saved" for 3 s after each save, then "Saved {time}" (refreshed every 30 s).
  const [agedFor, setAgedFor] = useState<string | null>(null);
  const fresh = agedFor !== st.savedAt;
  const [, tick] = useState(0);
  useEffect(() => {
    if (st.status !== "saved") return;
    const at = st.savedAt;
    const t = setTimeout(() => setAgedFor(at), 3000);
    const i = setInterval(() => tick((n) => n + 1), 30_000);
    return () => {
      clearTimeout(t);
      clearInterval(i);
    };
  }, [st.status, st.savedAt]);

  let body: ReactNode = null;
  if (st.status === "saving") {
    body = (
      <span className="inline-flex items-center gap-1.5">
        <span className="lumen-dots inline-flex gap-[3px]" aria-hidden>
          <i className="size-1 animate-pulse rounded-full bg-subtle" />
          <i className="size-1 animate-pulse rounded-full bg-subtle [animation-delay:150ms]" />
          <i className="size-1 animate-pulse rounded-full bg-subtle [animation-delay:300ms]" />
        </span>
        {m.saving}
      </span>
    );
  } else if (st.status === "offline") {
    body = (
      <span className="inline-flex items-center gap-1.5 text-brand-orange">
        <CloudOff className="size-3.5" aria-hidden />
        {m.offlineShort}
      </span>
    );
  } else if (st.status === "failed") {
    body = (
      <span className="inline-flex items-center gap-1.5 text-destructive">
        {m.failed}
        <button type="button" onClick={onRetry} className="font-medium underline underline-offset-2">
          {m.retry}
        </button>
      </span>
    );
  } else if (st.status === "saved" || (st.status === "idle" && st.savedAt)) {
    body = (
      <span className="inline-flex items-center gap-1.5">
        <Check className="size-3.5" aria-hidden />
        {fresh && st.status === "saved" ? m.saved : format(m.savedAt, { time: relativeTime(st.savedAt ?? "", locale) })}
      </span>
    );
  } else if (st.dirty) {
    body = m.unsaved;
  }
  return (
    <span role="status" aria-live="polite" className="shrink-0 text-[12.5px] whitespace-nowrap text-subtle max-sm:[&_span>span:last-child]:hidden">
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={`${st.status}:${fresh}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: DUR.fast, ease: EASE }}
          className="inline-flex"
        >
          {body}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

function Banner({ children, onClose }: { children: ReactNode; onClose?: () => void }) {
  const m = useMessages().pages.limits;
  return (
    <div role="status" className="mb-2 flex items-center gap-2.5 rounded-[14px] bg-brand-orange-soft px-3 py-2 text-[13px] leading-[19px] text-foreground-secondary">
      <span className="min-w-0 flex-1">{children}</span>
      {onClose && (
        <button type="button" onClick={onClose} aria-label={m.close} className="shrink-0 rounded-full px-1.5 text-[15px] leading-none text-icon hover:bg-accent">
          ×
        </button>
      )}
    </div>
  );
}

function Banners({ st, pageId, onCopy }: { st: PageState; pageId: string; onCopy: () => Promise<void> }) {
  const m = useMessages().pages;
  const n = st.notices;
  const close = (k: keyof PageState["notices"]) => () => setNotice(pageId, k, false);
  const linkCls = "font-medium text-foreground underline underline-offset-[3px] whitespace-nowrap";
  const next = typeof window === "undefined" ? "/pages" : window.location.pathname + window.location.search;
  return (
    <>
      {st.otherTab && (
        <Banner>
          {m.save.otherTab}.{" "}
          <button type="button" disabled={st.takingOver} onClick={() => void editHere(pageId)} className={linkCls}>
            {m.save.editHere}
          </button>
        </Banner>
      )}
      {st.status === "offline" && <Banner>{m.save.offline}</Banner>}
      {st.status === "tooBig" && <Banner>{m.save.tooBig}</Banner>}
      {st.status === "signedOut" && (
        <Banner>
          {m.save.signedOut}.{" "}
          <a href={`/login?next=${encodeURIComponent(next)}`} target="_blank" rel="noopener" className={linkCls}>
            {m.save.signIn}
          </a>{" "}
          ·{" "}
          <button type="button" onClick={() => retrySave(pageId)} className={linkCls}>
            {m.save.retry}
          </button>
        </Banner>
      )}
      {st.status === "rateLimited" && <Banner>{m.save.rateLimited}</Banner>}
      {st.status === "quota" && (
        <Banner>
          {st.quotaDemo ? m.importFile.demoFull : m.errors.quotaStorage}{" "}
          <button type="button" onClick={() => void onCopy()} className={linkCls}>
            {m.save.copyMine}
          </button>
        </Banner>
      )}
      {n.draftRefused && <Banner onClose={close("draftRefused")}>{m.save.draftRefused}</Banner>}
      {n.restoredDraft && <Banner onClose={close("restoredDraft")}>{m.save.restoredDraft}</Banner>}
      {n.historyFull && <Banner onClose={close("historyFull")}>{m.save.historyFull}</Banner>}
      {n.pasteRefused && <Banner onClose={close("pasteRefused")}>{m.save.pasteTooBig}</Banner>}
      {n.nearLimit && !n.pasteRefused && <Banner onClose={close("nearLimit")}>{m.save.nearLimit}</Banner>}
    </>
  );
}

/** 409 on save (FRONTEND.md §12.8): two versions side by side; Escape and the backdrop do not choose. */
function ConflictDialog({ st, pageId, editor }: { st: PageState; pageId: string; editor: PageEditorHandle | null }) {
  const m = useMessages().pages;
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const c = st.conflict;
  const lines = (s: string) => s.split("\n").filter((l) => l.trim()).slice(0, 6).join("\n");
  const choose = async (fn: (id: string) => Promise<void>) => {
    setBusy(true);
    setFailed(false);
    try {
      await fn(pageId);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!c} onOpenChange={() => undefined} disablePointerDismissal>
      <DialogContent
        showCloseButton={false}
        // Focus goes back to the editor (where the person was typing), never to the page body.
        finalFocus={() => {
          editor?.focus();
          return false;
        }}
        className="gap-4 rounded-[26px] p-5 sm:max-w-[460px]"
      >
        <DialogHeader>
          <DialogTitle className="text-[17px]">{m.conflict.title}</DialogTitle>
          <DialogDescription className="text-[13.5px] leading-[20px]">{m.conflict.body}</DialogDescription>
        </DialogHeader>
        {c && (
          <div className="grid gap-2.5 sm:grid-cols-2">
            {[
              { head: m.conflict.mine, copy: c.mine },
              { head: format(m.conflict.other, { time: relativeTime(c.other.updatedAt, locale) }), copy: c.other },
            ].map((v) => (
              <div key={v.head} className="flex min-w-0 flex-col gap-1.5 rounded-[16px] bg-foreground/[0.035] p-3 ring-1 ring-foreground/10">
                <span className="text-[12px] font-medium text-muted-foreground">{v.head}</span>
                <span className="truncate text-[13.5px] font-semibold text-foreground">{v.copy.title}</span>
                <span className="line-clamp-6 text-[12.5px] leading-[18px] whitespace-pre-line text-foreground-secondary">{lines(v.copy.content) || "—"}</span>
              </div>
            ))}
          </div>
        )}
        {failed && (
          <p role="alert" className="text-[13px] text-destructive">
            {m.errors.generic}
          </p>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" disabled={busy} onClick={() => void choose(useOther)}>
            {m.conflict.useOther}
          </Button>
          <Button disabled={busy} onClick={() => void choose(keepMine)} className={cn("bg-primary-fill")}>
            {m.conflict.keepMine}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The height of the on-screen keyboard (layout viewport bottom minus visual viewport bottom), written to `--lumen-kb`
 * on the toolbar dock so a phone's docked toolbar sits right above the keyboard. 0 on a desktop.
 */
function useKeyboardInset(ref: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv) return;
    const set = () => {
      const kb = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
      ref.current?.style.setProperty("--lumen-kb", `${kb}px`);
    };
    set();
    vv.addEventListener("resize", set);
    vv.addEventListener("scroll", set);
    return () => {
      vv.removeEventListener("resize", set);
      vv.removeEventListener("scroll", set);
    };
  }, [ref]);
}
