"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Icon } from "@/components/icon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { api } from "@/lib/api";
import { openFileAsPage, type ImportResult } from "@/lib/pages/import";
import type { DocumentDto, PageResponse } from "@/types/api";

const PDF = (d: DocumentDto) => d.mime === "application/pdf" || /\.pdf$/i.test(d.filename);

/** Why a file cannot be opened as a page right now, or null. */
export function editAsPageBlock(d: DocumentDto, m: ReturnType<typeof useMessages>["pages"]["importFile"]): string | null {
  if (PDF(d)) return m.pdf;
  if (d.status === "FAILED") return m.unreadable;
  if (d.status !== "READY") return m.preparing;
  return null;
}

/**
 * "Edit as a page" (ticket s4 part D): makes an editable copy of an uploaded .txt, .md or .docx file and opens it.
 * When a page from this file already exists: "Open it" or "Make another copy". Disabled while it works, and for PDFs
 * and files that are not ready (the reason is the tooltip).
 */
export function useEditAsPage(chatId?: string | null) {
  const all = useMessages().pages;
  const m = all.importFile;
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [exists, setExists] = useState<{ doc: DocumentDto; pageId: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const errorText = (r: Extract<ImportResult, { ok: false; code: string }>) =>
    r.code === "pdf" ? m.pdf
    : r.code === "notReady" ? m.preparing
    : r.code === "tooLong" ? format(m.tooLong, { n: r.n ?? "…" })
    : r.code === "unreadable" ? m.unreadable
    : all.newPage.failed;

  const run = async (doc: DocumentDto, again = false) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await openFileAsPage(doc.id, { chatId, again });
      if (r.ok) router.push(`/pages/${r.page.id}`);
      else if ("exists" in r) setExists({ doc, pageId: r.exists.id });
      else setError(errorText(r));
    } finally {
      setBusy(false);
    }
  };

  const dialog = (
    <Dialog open={!!exists} onOpenChange={(v) => !v && !busy && setExists(null)}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle>{m.exists}</DialogTitle>
          <DialogDescription>{m.hint}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              const d = exists!.doc;
              setExists(null);
              void run(d, true);
            }}
          >
            {m.makeAnother}
          </Button>
          <Button disabled={busy} className="bg-primary-fill" onClick={() => router.push(`/pages/${exists!.pageId}`)}>
            {m.openIt}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
  return { run, busy, error, clearError: () => setError(null), dialog };
}

/** The file viewer's header button. */
export function EditAsPageButton({ doc, chatId }: { doc: DocumentDto; chatId?: string | null }) {
  const m = useMessages().pages.importFile;
  const { run, busy, error, dialog } = useEditAsPage(chatId);
  const block = editAsPageBlock(doc, m);
  return (
    <>
      <button
        type="button"
        disabled={busy || !!block}
        onClick={() => void run(doc)}
        title={block ?? error ?? m.hint}
        aria-label={m.action}
        className="flex h-8 items-center gap-1.5 rounded-2xl px-2.5 text-[12.5px] font-medium text-icon transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent"
      >
        <Icon name="nav-page" size={15} />
        <span className="max-sm:hidden">{m.action}</span>
      </button>
      {error && (
        <span role="alert" className="sr-only">
          {error}
        </span>
      )}
      {dialog}
    </>
  );
}

/**
 * "From a file" on the Pages home: the uploaded files, each with its state (PDFs and files still being prepared are
 * greyed with their reason, no hint of conversion). A click makes the page.
 */
export function FromFileButton({ className, label }: { className: string; label: string }) {
  const all = useMessages().pages;
  const m = all.importFile;
  const [open, setOpen] = useState(false);
  const [docs, setDocs] = useState<DocumentDto[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const { run, busy, error, dialog } = useEditAsPage(null);
  const show = async () => {
    setOpen(true);
    setLoadFailed(false);
    try {
      const r = await api.get<PageResponse<DocumentDto>>("/api/documents?size=100");
      setDocs(r.items);
    } catch {
      setLoadFailed(true);
    }
  };
  return (
    <>
      <button type="button" onClick={() => void show()} title={all.newPage.fromFileHint} className={className}>
        {label}
      </button>
      <Dialog open={open} onOpenChange={(v) => !v && !busy && setOpen(false)}>
        <DialogContent className="sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle>{all.newPage.fromFile}</DialogTitle>
            <DialogDescription>{all.newPage.fromFileHint}</DialogDescription>
          </DialogHeader>
          {loadFailed && <p className="text-[13px] text-foreground-secondary">{all.newPage.failed}</p>}
          {!loadFailed && docs === null && <p className="text-[13px] text-muted-foreground">…</p>}
          {docs && (
            <ul className="flex max-h-[50dvh] flex-col gap-1 overflow-y-auto">
              {docs.length === 0 && <li className="text-[13px] text-muted-foreground">{all.importFile.none}</li>}
              {docs.map((d) => {
                const block = editAsPageBlock(d, m);
                return (
                  <li key={d.id}>
                    <button
                      type="button"
                      disabled={busy || !!block}
                      onClick={() => void run(d)}
                      className="flex w-full items-center gap-2.5 rounded-[12px] px-2.5 py-2 text-left hover:bg-accent disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
                    >
                      <Icon name="nav-page" size={15} />
                      <span className="min-w-0 flex-1 truncate text-[13.5px]">{d.filename}</span>
                      {block && <span className="shrink-0 text-[12px] text-muted-foreground">{block}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {error && (
            <p role="alert" className="text-[13px] text-destructive">
              {error}
            </p>
          )}
        </DialogContent>
      </Dialog>
      {dialog}
    </>
  );
}
