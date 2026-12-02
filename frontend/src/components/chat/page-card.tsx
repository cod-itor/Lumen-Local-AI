"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/icon";
import { format } from "@/i18n/messages";
import { useLocale, useMessages } from "@/i18n/provider";
import { api, ApiError } from "@/lib/api";
import { closeDockedPage, openDockedPage, useDockedPageId, useIsWide } from "@/lib/pages/dock";
import { addPageRow, removePageRow } from "@/lib/pages/list-store";
import { PAGE_MODE_ON, setJustChat, useJustChat } from "@/lib/pages/chat-mode";
import { usePageState } from "@/lib/pages/store";
import { cn } from "@/lib/utils";
import { isRunning, stopRun, useRun } from "@/lib/pages/runner";
import { relativeTime } from "@/components/pages/relative-time";
import type { MessageDto, PageDto } from "@/types/api";

/** "Open as a page" under answers (switch off here if it misbehaves; nothing else depends on it). */
export const OPEN_AS_PAGE = true;

/** An assistant message that opened a page (meta.page CREATE) is drawn as this card, not as an answer. */
export const isPageMessage = (msg: MessageDto) => msg.role === "ASSISTANT" && msg.meta?.page?.action === "CREATE" && !!msg.meta.page.pageId;

type Loaded = { page: PageDto } | { gone: true } | null;

/**
 * The chat's card for a page Lumen writes (FRONTEND.md §12.2): title, progress or size, Open. No follow-up chips and
 * no answer actions: the message is not an answer.
 */
export function PageCard({ message, chatId, onAnswerInChat, busy = false }: {
  message: MessageDto;
  chatId: string;
  /** "Answer in chat instead": the thread resends the question with page mode NEVER (regenerateOf this message). */
  onAnswerInChat?: () => void;
  busy?: boolean;
}) {
  const m = useMessages().pages.card;
  const locale = useLocale();
  const router = useRouter();
  const pageId = message.meta.page?.pageId ?? "";
  const run = useRun(pageId);
  const [loaded, setLoaded] = useState<Loaded>(null);

  useEffect(() => {
    let live = true;
    api
      .get<PageDto>(`/api/pages/${pageId}`)
      .then((page) => live && setLoaded({ page }))
      .catch((e) => live && e instanceof ApiError && e.status === 404 && setLoaded({ gone: true }));
    return () => {
      live = false;
    };
  }, [pageId, run.phase, run.written]);

  const open = () => {
    if (window.matchMedia("(min-width: 1200px)").matches) openDockedPage(pageId);
    else router.push(`/pages/${pageId}?from=${chatId}`);
  };

  /** Stops Lumen, deletes the page only when it is still empty (nobody has written in it), then answers in chat. */
  const answerInChat = async () => {
    if (!onAnswerInChat) return;
    await stopRun(pageId);
    const now = await api.get<PageDto>(`/api/pages/${pageId}`).catch(() => null);
    if (now && !now.content.trim()) {
      await api.del(`/api/pages/${pageId}?expectedRevision=${now.revision}`).catch(() => undefined);
      removePageRow(pageId);
      setLoaded({ gone: true });
    }
    if (new URLSearchParams(window.location.search).get("page") === pageId) closeDockedPage();
    onAnswerInChat();
  };

  const page = loaded && "page" in loaded ? loaded.page : null;
  const items = page?.writing?.items.filter((i) => i.status !== "SKIPPED") ?? [];
  const done = items.filter((i) => i.status === "READY").length;
  const line = !page
    ? null
    : isRunning(run)
      ? format(m.writing, { n: done, total: items.length || "…" })
      : run.phase === "paused" && items.length > done
        ? format(m.stopped, { n: done, total: items.length })
        : format(m.meta, { words: page.wordCount, time: relativeTime(page.updatedAt, locale) });

  return (
    <div className="flex w-full flex-col gap-3">
      <p className="text-[15px] text-foreground/90">{m.intro}</p>
      {loaded && "gone" in loaded ? (
        <div className="flex max-w-[420px] items-center gap-3 rounded-2xl border border-border/60 px-4 py-3 text-[13px] text-muted-foreground">
          <Icon name="nav-page" size={16} />
          {m.deleted}
        </div>
      ) : (
        <div className="flex max-w-[420px] items-center gap-3 rounded-2xl border border-border/60 bg-foreground/[0.03] px-4 py-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-foreground/[0.06]">
            <Icon name="nav-page" size={17} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[14px] font-medium" aria-label={page ? format(m.label, { title: page.title }) : undefined}>
              {page?.title ?? "…"}
            </span>
            {line && <span className="truncate text-[12px] text-muted-foreground">{line}</span>}
          </span>
          <button
            type="button"
            onClick={open}
            className="shrink-0 rounded-full border border-border/70 px-3 py-1.5 text-[13px] font-medium hover:bg-foreground/[0.06] focus-visible:outline-2 focus-visible:outline-ring"
          >
            {m.open}
          </button>
        </div>
      )}
      {onAnswerInChat && (
        <button
          type="button"
          onClick={() => void answerInChat()}
          disabled={busy}
          className="self-start text-[13px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline disabled:opacity-50"
        >
          {m.answerInChat}
        </button>
      )}
    </div>
  );
}

/** The answer's first line (its first sentence when it is not a heading), without Markdown marks or [n], ≤ 80 chars. */
function titleFrom(content: string) {
  const raw = content.split("\n").find((l) => l.trim()) ?? "";
  const first = raw.replace(/\[\d+\]/g, "").replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();
  const line = /^\s*#/.test(raw) ? first : (first.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? first);
  return line.replace(/[.:]$/, "").slice(0, 80) || undefined;
}

/** "Open as a page" under a finished answer: a new page from the answer (origin MESSAGE), opened beside the chat. */
export function OpenAsPage({ message, className }: { message: MessageDto; className: string }) {
  const m = useMessages();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const sources = message.meta.sources.slice(0, 50).map((s) => ({ n: s.n, kind: s.kind, title: s.title.slice(0, 500), url: s.url ?? null, documentId: s.documentId ?? null }));
      const page = await api.post<PageDto>("/api/pages", {
        title: titleFrom(message.content), content: message.content, chatId: message.chatId, sourceMessageId: message.id, sources,
      });
      addPageRow(page);
      if (window.matchMedia("(min-width: 1200px)").matches) openDockedPage(page.id);
      else router.push(`/pages/${page.id}?from=${message.chatId}`);
    } catch (e) {
      const er = m.pages.errors;
      const quota = e instanceof ApiError && e.code === "QUOTA_EXCEEDED" ? e.details?.quota : null;
      setError(quota === "pages" ? er.quotaPages : quota === "pageStorage" ? er.quotaStorage : er.generic);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
    <button type="button" onClick={() => void run()} disabled={busy} aria-label={m.app.chat.actions.openAsPage} title={m.app.chat.actions.openAsPage} className={className}>
      <Icon name="nav-page" size={15} />
    </button>
    {error && <span role="alert" className="ml-1 text-[12px] text-destructive">{error}</span>}
    </>
  );
}

/** Above the composer while a page is docked: "Editing {title}" with a "Just chat" switch (UI decision 2). */
export function PageModeChip() {
  const pageId = useDockedPageId();
  const wide = useIsWide();
  if (!PAGE_MODE_ON || !pageId || !wide) return null;
  return <PageModeChipFor pageId={pageId} />;
}

function PageModeChipFor({ pageId }: { pageId: string }) {
  const m = useMessages().app.composer.pageChip;
  const st = usePageState(pageId);
  const chat = useJustChat(pageId);
  const title = st.title || st.page?.title || "…";
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className={cn("flex min-w-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12.5px]", chat ? "border-border/50 text-muted-foreground" : "border-brand-blue/40 bg-brand-blue-soft text-foreground")}>
        <Icon name="nav-page" size={13} />
        <span className="max-w-[180px] truncate">{format(m.edit, { title })}</span>
      </span>
      <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[12.5px] text-muted-foreground" title={m.chatHint}>
        <input type="checkbox" role="switch" checked={chat} onChange={(e) => setJustChat(pageId, e.target.checked)} className="size-3.5 accent-current" />
        {m.chat}
      </label>
    </span>
  );
}
