"use client";

import { FromFileButton } from "./edit-as-page";
import { MoreHorizontal, Plus, Search, X } from "lucide-react";
import { motion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "@/components/icon";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { format } from "@/i18n/messages";
import { useLocale, useMessages } from "@/i18n/provider";
import { api, ApiError } from "@/lib/api";
import { DUR, EASE } from "@/lib/motion";
import {
  addPageRow,
  isLumenPage,
  loadMorePages,
  loadPages,
  patchPageRow,
  rememberListScroll,
  removePageRow,
  setPagesFilter,
  usePagesList,
} from "@/lib/pages/list-store";
import { cn } from "@/lib/utils";
import type { PageDto, PageSaveResult, PageSummaryDto } from "@/types/api";
import { DocumentCopyMenuItem } from "./document-copy";
import { DeletePageDialog, RenamePageDialog } from "./page-dialogs";
import { relativeTime } from "./relative-time";

type Prompt = { kind: "rename" | "delete"; page: PageSummaryDto } | null;

/** /pages (FRONTEND.md §12.10): newest edit first, title search, load more, row menu. */
export function PagesHome() {
  const m = useMessages().pages;
  const list = usePagesList();
  const router = useRouter();
  const [query, setQuery] = useState(list.q);
  const [prompt, setPrompt] = useState<Prompt>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  // First load (or a fresh read when coming back, keeping the rows on screen meanwhile).
  useEffect(() => {
    void loadPages(list.q, true);
    // only on mount: the search box drives later loads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Search: 200 ms after the last key.
  useEffect(() => {
    if (query === list.q) return;
    const t = setTimeout(() => void loadPages(query), 200);
    return () => clearTimeout(t);
  }, [query, list.q]);

  // Back to the list: the scroll position comes back once the rows are there.
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (restored.current || list.status !== "ready" || !scroller.current) return;
    restored.current = true;
    scroller.current.scrollTop = list.scrollTop;
  }, [list.status, list.scrollTop]);
  useEffect(() => {
    const el = scroller.current;
    return () => {
      if (el) rememberListScroll(el.scrollTop);
    };
  }, []);

  const full = list.limits !== null && list.total !== null && list.total >= list.limits.maxPages;

  const createBlank = async () => {
    if (creating || full) return;
    setCreating(true);
    setCreateError(null);
    try {
      const page = await api.post<PageDto>("/api/pages", {});
      addPageRow(page);
      router.push(`/pages/${page.id}`);
    } catch (e) {
      setCreating(false);
      setCreateError(
        e instanceof ApiError && e.code === "QUOTA_EXCEEDED"
          ? e.details?.quota === "pages"
            ? m.errors.quotaPages
            : e.details?.demo
              ? m.importFile.demoFull
              : m.errors.quotaStorage
          : m.newPage.failed,
      );
    }
  };

  const duplicate = async (row: PageSummaryDto) => {
    try {
      const page = await api.post<PageDto>("/api/pages", { copyOf: row.id });
      addPageRow(page);
    } catch (e) {
      setCreateError(e instanceof ApiError && e.code === "QUOTA_EXCEEDED" ? m.errors.quotaPages : m.newPage.failed);
    }
  };

  const rename = async (row: PageSummaryDto, title: string) => {
    const save = (rev: number) => api.patch<PageSaveResult>(`/api/pages/${row.id}`, { expectedRevision: rev, title });
    let r: PageSaveResult;
    try {
      r = await save(row.revision);
    } catch (e) {
      // Only the title changes, so a newer revision is safe to rename on.
      if (!(e instanceof ApiError && e.status === 409)) throw e;
      const fresh = await api.get<PageDto>(`/api/pages/${row.id}`);
      r = await save(fresh.revision);
    }
    patchPageRow(row.id, { title, titleSource: "USER", revision: r.revision, updatedAt: r.updatedAt });
  };

  const remove = async (row: PageSummaryDto) => {
    try {
      await api.del(`/api/pages/${row.id}?expectedRevision=${row.revision}`);
    } catch (e) {
      if (!(e instanceof ApiError && (e.status === 409 || e.status === 404))) throw e;
      if (e.status === 409) await api.del(`/api/pages/${row.id}`);
    }
    removePageRow(row.id);
    try {
      new BroadcastChannel("lumen-pages").postMessage({ type: "deleted", pageId: row.id, tabId: "list" });
    } catch {
      // no channel: other tabs find out on their next save (404)
    }
  };

  const searching = list.q !== "";

  return (
    <div ref={scroller} className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-5 px-4 pt-6 pb-16">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="text-[26px] leading-[34px] font-semibold tracking-[-0.4px] text-foreground">{m.list.title}</h1>
            <p className="text-[14px] text-muted-foreground">{m.list.subtitle}</p>
          </div>
          <span className="flex items-center gap-2">
          <FromFileButton
            label={m.newPage.fromFile}
            className="flex h-9 items-center rounded-full border border-border px-4 text-[13.5px] font-medium hover:bg-accent"
          />
          <button
            type="button"
            onClick={() => void createBlank()}
            disabled={creating || full}
            title={full ? format(m.list.full, { n: list.limits?.maxPages ?? 0 }) : m.newPage.blankHint}
            className="bg-primary-fill flex h-9 items-center gap-1.5 rounded-full px-4 text-[13.5px] font-medium transition-[filter] hover:brightness-110 disabled:opacity-40"
          >
            <Plus className="size-4" aria-hidden />
            {creating ? m.newPage.creating : m.nav.newPage}
          </button>
          </span>
        </header>
        {full && <p className="text-[13px] text-muted-foreground">{format(m.list.full, { n: list.limits?.maxPages ?? 0 })}</p>}
        {createError && (
          <p role="alert" className="rounded-[14px] bg-brand-orange-soft px-3 py-2 text-[13px] text-foreground-secondary">
            {createError}
          </p>
        )}

        <label className="glass flex h-[42px] items-center gap-2 rounded-[14px] px-3">
          <Search className="size-4 text-icon" aria-hidden />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={m.list.search}
            aria-label={m.list.search}
            className="min-w-0 flex-1 bg-transparent text-[14.5px] text-foreground outline-none placeholder:text-placeholder"
          />
          {query && (
            <button type="button" aria-label={m.list.clearSearch} onClick={() => setQuery("")} className="rounded-full p-1 text-icon hover:bg-accent">
              <X className="size-3.5" />
            </button>
          )}
        </label>

        <div role="radiogroup" aria-label={m.list.filterLabel} className="-mt-1 flex gap-1">
          {(["all", "lumen", "mine"] as const).map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={list.filter === f}
              onClick={() => setPagesFilter(f)}
              className={cn(
                "rounded-full px-3 py-1 text-[13px] transition-colors",
                list.filter === f ? "bg-foreground/[0.08] font-medium text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {f === "all" ? m.list.filterAll : f === "lumen" ? m.list.filterLumen : m.list.filterMine}
            </button>
          ))}
        </div>

        {list.status === "loading" || list.status === "idle" ? (
          <div className="flex flex-col gap-1" role="status" aria-label={m.list.loading}>
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex h-16 items-center gap-3 px-3">
                <span className="size-9 animate-pulse rounded-[11px] bg-foreground/8" />
                <span className="flex flex-1 flex-col gap-2">
                  <span className="h-3 w-1/2 animate-pulse rounded-full bg-foreground/8" />
                  <span className="h-2.5 w-1/3 animate-pulse rounded-full bg-foreground/6" />
                </span>
              </div>
            ))}
          </div>
        ) : list.status === "error" ? (
          <div className="flex flex-col items-start gap-2 py-6" role="alert">
            <p className="text-[14px] text-foreground-secondary">{m.list.loadError}</p>
            <button type="button" onClick={() => void loadPages(list.q, true)} className="rounded-full border border-border px-3.5 py-1.5 text-[13px] hover:bg-accent">
              {m.list.tryAgain}
            </button>
          </div>
        ) : list.items.length === 0 ? (
          searching ? (
            <p className="py-6 text-[14px] text-muted-foreground">{m.list.noMatch}</p>
          ) : (
            <div className="flex flex-col items-start gap-3 py-6">
              <p className="text-[14px] text-muted-foreground">
                {list.filter === "lumen" ? m.list.emptyLumen : list.filter === "mine" ? m.list.emptyMine : m.list.empty}
              </p>
              {list.filter !== "lumen" && (
              <button
                type="button"
                onClick={() => void createBlank()}
                disabled={creating || full}
                className="rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-accent disabled:opacity-40"
              >
                {m.list.emptyAction}
              </button>
              )}
            </div>
          )
        ) : (
          <ul className="flex flex-col gap-0.5">
            {list.items.map((p) => (
              <PageRow key={p.id} page={p} onPrompt={setPrompt} onDuplicate={(row) => void duplicate(row)} />
            ))}
          </ul>
        )}

        {list.status === "ready" && list.page + 1 < list.totalPages && (
          <button
            type="button"
            onClick={() => void loadMorePages()}
            disabled={list.loadingMore}
            className="self-center rounded-full border border-border px-4 py-1.5 text-[13px] hover:bg-accent disabled:opacity-50"
          >
            {list.loadingMore ? m.list.loading : m.list.loadMore}
          </button>
        )}
      </div>

      <RenamePageDialog
        open={prompt?.kind === "rename"}
        title={prompt?.page.title ?? ""}
        onClose={() => setPrompt(null)}
        onSave={(t) => (prompt ? rename(prompt.page, t) : Promise.resolve())}
      />
      <DeletePageDialog
        open={prompt?.kind === "delete"}
        title={prompt?.page.title ?? ""}
        hasChat={!!prompt?.page.chatId}
        onClose={() => setPrompt(null)}
        onConfirm={() => (prompt ? remove(prompt.page) : Promise.resolve())}
      />
    </div>
  );
}

function PageRow({
  page,
  onPrompt,
  onDuplicate,
}: {
  page: PageSummaryDto;
  onPrompt: (p: Prompt) => void;
  onDuplicate: (p: PageSummaryDto) => void;
}) {
  const m = useMessages().pages;
  const locale = useLocale();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const byLumen = isLumenPage(page);
  // The chat a Lumen page came from is a link of its own (drawn above the row's link), not part of the meta text.
  const chatLink = byLumen && page.chatId && page.chatTitle ? { id: page.chatId, title: page.chatTitle } : null;
  const origin =
    chatLink || byLumen
      ? null
      : page.origin === "IMPORT" && page.sourceFilename
        ? format(m.list.fromFile, { file: page.sourceFilename })
        : page.origin === "TRANSLATION"
          ? m.list.translationOf
          : m.list.blank;
  const words = page.wordCount === 1 ? m.list.wordsOne : format(m.list.words, { n: page.wordCount });
  const meta = [origin, page.wordCount > 0 ? words : null, format(m.list.edited, { time: relativeTime(page.updatedAt, locale) })]
    .filter(Boolean)
    .join(" · ");

  return (
    <motion.li layout="position" transition={{ duration: DUR.base, ease: EASE }} className="group/row relative">
      <div className="flex h-16 items-center gap-3 rounded-[14px] px-3 pr-12 transition-colors group-hover/row:bg-accent has-[a[data-row-link]:focus-visible]:bg-accent">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-[11px] bg-foreground/[0.06]">
          <Icon name="nav-page" size={18} className="text-foreground-tertiary" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
          <span className="flex min-w-0 items-center gap-2">
            {/* The row's link: its ::after covers the whole row (the chat link and the menu sit above it). */}
            <Link
              href={`/pages/${page.id}`}
              data-row-link
              className="truncate text-[14.5px] font-medium text-foreground outline-none after:absolute after:inset-0 after:rounded-[14px]"
            >
              {page.title}
            </Link>
            {byLumen && (
              <span className="shrink-0 rounded-full bg-brand-blue-soft px-2 py-px text-[11px] font-medium text-foreground-secondary">{m.list.byLumen}</span>
            )}
          </span>
          <span className="flex min-w-0 items-center gap-1 text-[12.5px] text-muted-foreground">
            {chatLink && (
              <Link
                href={`/chat/${chatLink.id}`}
                aria-label={format(m.list.openChat, { chat: chatLink.title })}
                className="relative z-[1] max-w-[45%] shrink-0 truncate underline-offset-2 hover:text-foreground hover:underline"
              >
                {format(m.list.fromChat, { chat: chatLink.title })}
              </Link>
            )}
            {chatLink && meta && <span aria-hidden>·</span>}
            <span className="truncate">{meta}</span>
          </span>
        </span>
      </div>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger
          aria-label={format(m.list.more, { title: page.title })}
          className={cn(
            "absolute top-1/2 right-2 flex size-8 -translate-y-1/2 items-center justify-center rounded-[10px] text-icon transition-colors hover:bg-accent",
            menuOpen ? "opacity-100" : "opacity-100 sm:opacity-0 sm:group-focus-within/row:opacity-100 sm:group-hover/row:opacity-100",
          )}
        >
          <MoreHorizontal className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[168px]">
          <DropdownMenuItem onClick={() => router.push(`/pages/${page.id}`)}>{m.list.open}</DropdownMenuItem>
          <DropdownMenuItem onClick={() => onPrompt({ kind: "rename", page })}>{m.list.rename}</DropdownMenuItem>
          <DropdownMenuItem onClick={() => onDuplicate(page)}>{m.list.duplicate}</DropdownMenuItem>
          <DocumentCopyMenuItem page={page} />
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => onPrompt({ kind: "delete", page })}>
            {m.list.delete}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </motion.li>
  );
}
