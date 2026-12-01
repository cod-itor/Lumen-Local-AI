"use client";

import { AnimatePresence, motion } from "motion/react";
import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { setupErrorOf } from "@/components/app/setup-notice";
import { docsDraftHref } from "@/components/documents/new-docs-chat";
import { FileBadge } from "@/components/documents/file-badge";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { setDocsQuestion } from "@/lib/docs-handoff";
import { fileKind, uploadErrorCode, useDocuments } from "@/lib/documents";
import { DUR, EASE } from "@/lib/motion";
import { useOptionalStatus } from "@/lib/status";
import { cn } from "@/lib/utils";

/** Same types and limit as the Documents upload (API_CONTRACT §4.5, `library.limits`). */
export const MAX_MB = 25;
const DOC_EXT = /\.(pdf|docx|txt|md)$/i;
const IMAGE = (f: File) => f.type.startsWith("image/") || /\.(png|jpe?g|gif|webp|heic|heif|bmp|svg|avif)$/i.test(f.name);

type Item = { key: string; name: string; docId?: string; error?: string; already?: boolean };

/**
 * Files attached in the general chat are a Documents action (owner): they are uploaded to the library with progress in
 * place, and once ready the Documents chat opens with exactly those files; a typed question goes along and is sent as
 * its first message. The general chat never answers about a file.
 */
export function useAttachToDocuments() {
  const msgs = useMessages();
  const t = msgs.app.chat.attach;
  const lib = msgs.app.documents.library;
  const docs = useDocuments();
  const status = useOptionalStatus();
  const router = useRouter();
  const [items, setItems] = useState<Item[]>([]);
  const [line, setLine] = useState<string | null>(null);
  const text = useRef("");
  const [hasText, setHasText] = useState(false);
  const opened = useRef(false);

  const onFiles = async (files: File[]) => {
    if (files.length === 0) return;
    // Documents not installed / not running: refuse before uploading, with the existing notice.
    if (docs.unavailable) {
      setLine(docs.unavailable);
      return;
    }
    const images = files.filter(IMAGE);
    const rest = files.filter((f) => !IMAGE(f));
    setLine(images.length > 0 ? t.images : null);
    if (rest.length === 0) return;
    opened.current = false;
    const batch: Item[] = rest.map((f, i) => ({ key: `${Date.now()}-${i}`, name: f.name }));
    setItems(batch);
    for (const [i, f] of rest.entries()) {
      const key = batch[i].key;
      const set = (patch: Partial<Item>) => setItems((list) => list.map((x) => (x.key === key ? { ...x, ...patch } : x)));
      if (!DOC_EXT.test(f.name)) {
        set({ error: lib.errors.UNSUPPORTED_FILE_TYPE });
        continue;
      }
      if (f.size > MAX_MB * 1024 * 1024) {
        set({ error: lib.errors.FILE_TOO_LARGE });
        continue;
      }
      // An already-stored ready file is not uploaded again (the server would dedupe it too, by content).
      const same = docs.documents.find((d) => d.filename === f.name && d.sizeBytes === f.size && d.status === "READY");
      if (same) {
        set({ docId: same.id, already: true });
        continue;
      }
      try {
        const r = await docs.upload(f);
        set({ docId: r.document.id, already: r.duplicate });
      } catch (e) {
        const code = uploadErrorCode(e) as keyof typeof lib.errors;
        set({ error: setupErrorOf(msgs.app.setup, e, status) ?? lib.errors[code] ?? lib.errors.GENERIC });
      }
    }
  };

  // Each file's state: its upload, then the library's indexing status.
  const view = items.map((it) => {
    const d = it.docId ? docs.documents.find((x) => x.id === it.docId) : undefined;
    const failed = it.error ?? (d?.status === "FAILED" ? (docs.failures[d.id] ?? d.error ?? msgs.app.documents.meta.failed) : null);
    const state: "uploading" | "preparing" | "ready" | "failed" = failed
      ? "failed"
      : !it.docId
        ? "uploading"
        : d?.status === "READY"
          ? "ready"
          : d
            ? "preparing"
            : "failed";
    return { ...it, d, state, failed: failed ?? (state === "failed" ? lib.notFound : null) };
  });
  const settled = view.length > 0 && view.every((v) => v.state === "ready" || v.state === "failed");
  const ready = view.filter((v) => v.state === "ready").map((v) => v.docId!);
  const anyFailed = view.some((v) => v.state === "failed");

  const open = (ids: string[]) => {
    if (opened.current || ids.length === 0) return;
    opened.current = true;
    setDocsQuestion(ids, text.current);
    router.push(docsDraftHref(ids));
  };
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });
  // Everything ready: open the Documents chat for exactly these files (a failure waits for the person).
  const go = settled && !anyFailed && ready.length > 0;
  const readyKey = ready.join(",");
  useEffect(() => {
    if (go) openRef.current(readyKey.split(","));
  }, [go, readyKey]);

  const dismiss = () => {
    setItems([]);
    setLine(null);
  };

  const panel: ReactNode = (
    <AnimatePresence initial={false}>
      {(view.length > 0 || line) && (
        <motion.section
          key="attach"
          aria-label={t.status}
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: DUR.base, ease: EASE }}
          className="overflow-hidden"
        >
          <div className="glass mb-2 flex flex-col gap-1.5 rounded-[20px] px-3 py-2.5">
            <div className="flex items-start gap-2">
              <ul className="flex min-w-0 flex-1 flex-col gap-1">
                {view.map((v) => (
                  <li key={v.key} className="flex min-w-0 items-center gap-2.5">
                    <span className="scale-[0.8]">
                      <FileBadge kind={fileKind({ filename: v.name, mime: "" })} />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground" title={v.name}>
                      {v.name}
                    </span>
                    <span
                      className={cn(
                        "max-w-[55%] shrink-0 truncate text-[12px] tabular-nums",
                        v.state === "failed" ? "text-destructive" : v.state === "ready" ? "text-success-foreground" : "text-orange-foreground",
                      )}
                      title={v.failed ?? undefined}
                    >
                      {v.state === "uploading"
                        ? t.uploading
                        : v.state === "preparing"
                          ? docs.progress[v.docId!] !== undefined
                            ? format(t.preparing, { progress: Math.round(docs.progress[v.docId!] * 100) })
                            : t.preparingPlain // job done, the library is reading the new status
                          : v.state === "ready"
                            ? v.already
                              ? t.already
                              : t.ready
                            : v.failed}
                    </span>
                  </li>
                ))}
              </ul>
              {(settled || view.length === 0) && (
                <button
                  type="button"
                  onClick={dismiss}
                  aria-label={t.dismiss}
                  className="-mr-1 flex size-[26px] shrink-0 items-center justify-center rounded-full text-icon hover:bg-accent hover:text-foreground"
                >
                  <X size={14} aria-hidden />
                </button>
              )}
            </div>
            {/* Read out once per change: what happened, never the running percentage. */}
            <p role="status" className="text-[12.5px] text-muted-foreground empty:hidden">
              {line ?? (go ? t.opening : settled && anyFailed && hasText ? t.keptText : "")}
            </p>
            {settled && anyFailed && ready.length > 0 && (
              <button
                type="button"
                onClick={() => open(ready)}
                className="self-start rounded-full border border-border px-3 py-[5px] text-[12.5px] font-medium text-foreground hover:bg-accent"
              >
                {t.openReady}
              </button>
            )}
          </div>
        </motion.section>
      )}
    </AnimatePresence>
  );

  return {
    onFiles: (files: File[]) => void onFiles(files),
    onText: (v: string) => {
      text.current = v;
      setHasText(v.trim().length > 0);
    },
    panel,
  };
}
