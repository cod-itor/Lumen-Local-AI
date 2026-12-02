"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Markdown } from "@/components/chat/markdown";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { format } from "@/i18n/messages";
import { useLocale, useMessages } from "@/i18n/provider";
import { api, ApiError } from "@/lib/api";
import { addPageRow } from "@/lib/pages/list-store";
import { adoptRestored, flushPage, pageStateNow } from "@/lib/pages/store";
import type { PageDto, PageResponse, PageVersionDto, PageVersionSummaryDto } from "@/types/api";

/** Restores a version over the current page (saved first). Throws ApiError on 409 (STALE / AI_BUSY). */
export async function restoreVersion(pageId: string, versionId: string): Promise<PageDto> {
  await flushPage(pageId).catch(() => undefined);
  const now = pageStateNow(pageId);
  const page = await api.post<PageDto>(`/api/pages/${pageId}/versions/${versionId}/restore`, { expectedRevision: now?.page?.revision ?? 0 });
  adoptRestored(pageId, page);
  return page;
}

/** Undo of a restore: the newest BEFORE_RESTORE version goes back on the page. */
export async function undoRestore(pageId: string): Promise<boolean> {
  const list = await api.get<PageResponse<PageVersionSummaryDto>>(`/api/pages/${pageId}/versions?page=0&size=5`).catch(() => null);
  const before = list?.items.find((v) => v.reason === "BEFORE_RESTORE");
  if (!before) return false;
  await restoreVersion(pageId, before.id);
  return true;
}

/**
 * Version history (ticket s4 part B): a mode of the page surface. Versions grouped by day, previous / next, a
 * read-only preview, Restore (one confirm; what is on the page now is kept as a BEFORE_RESTORE version), Copy as a
 * new page, Save a version with an optional name, Back to editing.
 */
export function HistoryView({ pageId, title, onClose, onRestored }: {
  pageId: string;
  title: string;
  onClose: () => void;
  onRestored: () => void;
}) {
  const all = useMessages().pages;
  const m = all.history;
  const locale = useLocale();
  const router = useRouter();
  const [items, setItems] = useState<PageVersionSummaryDto[] | null>(null);
  const [more, setMore] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [at, setAt] = useState<string | null>(null);
  const [shown, setShown] = useState<PageVersionDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [label, setLabel] = useState("");
  const [naming, setNaming] = useState(false);

  const load = async (page: number) => {
    try {
      const r = await api.get<PageResponse<PageVersionSummaryDto>>(`/api/pages/${pageId}/versions?page=${page}&size=30`);
      setItems((old) => [...(page === 0 ? [] : old ?? []), ...r.items]);
      setMore(page + 1 < r.totalPages ? page + 1 : null);
      if (page === 0) setAt((cur) => cur ?? r.items[0]?.id ?? null);
    } catch {
      setFailed(true);
    }
  };
  useEffect(() => {
    void flushPage(pageId).catch(() => undefined).then(() => load(0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId]);

  useEffect(() => {
    if (!at) return;
    let live = true;
    api.get<PageVersionDto>(`/api/pages/${pageId}/versions/${at}`).then(
      (v) => live && setShown(v),
      () => live && setNote(m.failed),
    );
    return () => {
      live = false;
    };
  }, [at, pageId, m.failed]);

  const day = useMemo(() => new Intl.DateTimeFormat(locale === "km" ? "km-KH" : "en-GB", { dateStyle: "medium" }), [locale]);
  const time = useMemo(() => new Intl.DateTimeFormat(locale === "km" ? "km-KH" : "en-GB", { timeStyle: "short" }), [locale]);
  const groups = useMemo(() => {
    const out: { day: string; items: PageVersionSummaryDto[] }[] = [];
    for (const v of items ?? []) {
      const d = day.format(new Date(v.createdAt));
      if (out[out.length - 1]?.day !== d) out.push({ day: d, items: [] });
      out[out.length - 1].items.push(v);
    }
    return out;
  }, [items, day]);
  const index = items?.findIndex((v) => v.id === at) ?? -1;
  const optionText = (v: PageVersionSummaryDto) =>
    [time.format(new Date(v.createdAt)), m.reasons[v.reason] ?? v.reason, v.label].filter(Boolean).join(" · ");

  const errorOf = (e: unknown) =>
    e instanceof ApiError && e.status === 409 ? (e.details?.currentState === "AI_BUSY" ? m.busy : m.stale) : m.failed;

  const restore = async () => {
    if (!at) return;
    setBusy(true);
    setNote(null);
    try {
      await restoreVersion(pageId, at);
      setConfirm(false);
      onRestored();
    } catch (e) {
      setConfirm(false);
      setNote(errorOf(e));
    } finally {
      setBusy(false);
    }
  };

  const copyAsNew = async () => {
    if (!shown) return;
    setBusy(true);
    try {
      const page = await api.post<PageDto>("/api/pages", { title: format(m.copyTitle, { title: shown.title || title }).slice(0, 200), content: shown.content });
      addPageRow(page);
      router.push(`/pages/${page.id}`);
    } catch {
      setNote(m.failed);
    } finally {
      setBusy(false);
    }
  };

  const saveVersion = async () => {
    setBusy(true);
    setNote(null);
    try {
      await flushPage(pageId).catch(() => undefined);
      const name = label.trim().slice(0, 80);
      const v = await api.post<PageVersionSummaryDto>(`/api/pages/${pageId}/versions`, { reason: "MANUAL", ...(name ? { label: name } : {}) });
      setNaming(false);
      setLabel("");
      setNote(m.saved);
      setAt(v.id);
      await load(0);
    } catch {
      setNote(m.failed);
    } finally {
      setBusy(false);
    }
  };

  const pill = "rounded-full border border-border px-3 py-1.5 text-[13px] font-medium hover:bg-accent disabled:opacity-40";
  return (
    <div className="mx-auto flex w-[min(760px,calc(100%-32px))] flex-col gap-3 pt-4 pb-[120px]">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-[17px] font-semibold">{m.title}</h2>
        <button type="button" onClick={onClose} className={pill}>
          {m.back}
        </button>
      </div>

      {failed && <p className="text-[14px] text-foreground-secondary">{m.loadError}</p>}
      {!failed && items === null && <p className="text-[14px] text-muted-foreground">{m.loading}</p>}
      {!failed && items?.length === 0 && <p className="text-[14px] text-foreground-secondary">{m.empty}</p>}

      {!!items?.length && (
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" aria-label={m.next} title={m.next} disabled={index <= 0} onClick={() => setAt(items[index - 1].id)} className="flex size-8 items-center justify-center rounded-full hover:bg-accent disabled:opacity-40">
            <ChevronLeft className="size-4" />
          </button>
          <select
            aria-label={m.title}
            value={at ?? ""}
            onChange={(e) => setAt(e.target.value)}
            className="h-8 min-w-0 flex-1 rounded-[10px] border border-border bg-transparent px-2 text-[13px]"
          >
            {groups.map((g) => (
              <optgroup key={g.day} label={g.day}>
                {g.items.map((v) => (
                  <option key={v.id} value={v.id}>
                    {optionText(v)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <button type="button" aria-label={m.previous} title={m.previous} disabled={index < 0 || index >= items.length - 1} onClick={() => setAt(items[index + 1].id)} className="flex size-8 items-center justify-center rounded-full hover:bg-accent disabled:opacity-40">
            <ChevronRight className="size-4" />
          </button>
          {more !== null && (
            <button type="button" onClick={() => void load(more)} className="text-[12.5px] text-muted-foreground underline-offset-4 hover:underline">
              {m.loadMore}
            </button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {!!items?.length && (
          <>
            <button type="button" disabled={busy || !shown} onClick={() => setConfirm(true)} className={`${pill} bg-primary-fill border-transparent`}>
              {m.restore}
            </button>
            <button type="button" disabled={busy || !shown} onClick={() => void copyAsNew()} className={pill}>
              {m.copyAsNew}
            </button>
          </>
        )}
        {naming ? (
          <span className="flex items-center gap-1.5">
            <input
              autoFocus
              value={label}
              maxLength={80}
              placeholder={m.labelPlaceholder}
              onChange={(e) => setLabel(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void saveVersion()}
              className="h-8 w-[220px] rounded-[10px] border border-border bg-transparent px-2 text-[13px]"
            />
            <button type="button" disabled={busy} onClick={() => void saveVersion()} className={pill}>
              {m.save}
            </button>
          </span>
        ) : (
          <button type="button" disabled={busy} onClick={() => setNaming(true)} className={pill}>
            {m.saveVersion}
          </button>
        )}
      </div>
      {note && (
        <p role="status" className="text-[13px] text-foreground-secondary">
          {note}
        </p>
      )}

      {shown && shown.id === at && (
        <article aria-label={m.preview} className="rounded-[18px] p-5 ring-1 ring-foreground/10">
          <h1 className="mb-3 text-[24px] leading-[32px] font-semibold">{shown.title}</h1>
          {shown.content.trim() ? <Markdown text={shown.content} /> : <p className="text-muted-foreground">—</p>}
        </article>
      )}

      <Dialog open={confirm} onOpenChange={(v) => !v && !busy && setConfirm(false)}>
        <DialogContent className="sm:max-w-[420px]" finalFocus={false}>
          <DialogHeader>
            <DialogTitle>{m.restoreTitle}</DialogTitle>
            <DialogDescription>{m.restoreBody}</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setConfirm(false)}>
              {all.list.cancel}
            </Button>
            <Button disabled={busy} onClick={() => void restore()} className="bg-primary-fill">
              {m.restoreConfirm}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
