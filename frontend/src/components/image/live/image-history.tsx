"use client";

import { Dialog } from "@base-ui/react/dialog";
import { ArrowUpRight, X } from "lucide-react";
import { motion } from "motion/react";
import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { setupErrorOf, useFeatureText } from "@/components/app/setup-notice";
import { Icon } from "@/components/icon";
import { format } from "@/i18n/messages";
import { useLocale, useMessages } from "@/i18n/provider";
import { api, ApiError } from "@/lib/api";
import { followJob, useImages } from "@/lib/images";
import { DUR, EASE } from "@/lib/motion";
import { useOptionalStatus } from "@/lib/status";
import { cn } from "@/lib/utils";
import type { ImageDto, ImageSessionDto, PageResponse } from "@/types/api";

/**
 * Image → History (owner: "another tab that shows the pictures that were generated in the past"): every picture of
 * every image session, newest first. The API lists images per session, so this costs 1 request per 50 sessions plus
 * 1 per session (and 1 more per extra 100 pictures in a session), 4 at a time; pictures appear as their session loads.
 */
const SESSION_PAGE = 50;
const IMAGE_PAGE = 100;
const PARALLEL = 4;
/** Safety cap: 20 pages of sessions (1,000 sessions). */
const MAX_SESSION_PAGES = 20;

type Load = { kind: "loading" } | { kind: "ready" } | { kind: "error" };
type Busy = { label: "variations" | "bg"; progress: number } | null;

const newestFirst = (a: ImageDto, b: ImageDto) => b.createdAt.localeCompare(a.createdAt);

async function allSessions(): Promise<ImageSessionDto[]> {
  const out: ImageSessionDto[] = [];
  for (let p = 0; p < MAX_SESSION_PAGES; p++) {
    const page = await api.get<PageResponse<ImageSessionDto>>(`/api/image-sessions?page=${p}&size=${SESSION_PAGE}`);
    out.push(...page.items);
    if (p + 1 >= page.totalPages || page.items.length === 0) break;
  }
  return out;
}

async function sessionImages(id: string): Promise<ImageDto[]> {
  const out: ImageDto[] = [];
  for (let p = 0; ; p++) {
    const page = await api.get<PageResponse<ImageDto>>(`/api/images?sessionId=${id}&page=${p}&size=${IMAGE_PAGE}`);
    out.push(...page.items);
    if (p + 1 >= page.totalPages || page.items.length === 0) return out;
  }
}

export function ImageHistory() {
  const msgs = useMessages();
  const m = msgs.app.image.history;
  const store = useImages();
  const imagesOff = useFeatureText("images");
  const [images, setImages] = useState<ImageDto[]>([]);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [openId, setOpenId] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const gridRef = useRef<HTMLUListElement>(null);
  const openedAt = useRef(0);
  // Closing the viewer returns focus to the tile that opened it, or to the tile now in its place after a delete.
  const returnFocus = useCallback(() => {
    const tiles = gridRef.current?.querySelectorAll<HTMLButtonElement>(":scope > li > button");
    if (!tiles?.length) return true;
    return tiles[Math.min(openedAt.current, tiles.length - 1)];
  }, []);

  useEffect(() => {
    let cancelled = false;
    const live = () => !cancelled;
    const t = setTimeout(async () => {
      setLoad({ kind: "loading" });
      setImages([]);
      try {
        const queue = await allSessions();
        let failed = false;
        const worker = async () => {
          for (let s = queue.shift(); s && live(); s = queue.shift()) {
            const got = await sessionImages(s.id).catch(() => {
              failed = true;
              return [];
            });
            if (live() && got.length) setImages((list) => [...list, ...got].sort(newestFirst));
          }
        };
        await Promise.all(Array.from({ length: PARALLEL }, worker));
        if (live()) setLoad(failed ? { kind: "error" } : { kind: "ready" });
      } catch {
        if (live()) setLoad({ kind: "error" });
      }
    }, 0);
    return () => {
      clearTimeout(t);
      cancelled = true;
    };
  }, [attempt]);

  const open = images.find((i) => i.id === openId) ?? null;
  const added = useCallback((more: ImageDto[]) => setImages((list) => [...more, ...list].sort(newestFirst)), []);
  const removed = useCallback((id: string) => {
    setImages((list) => list.filter((i) => i.id !== id));
    setOpenId(null);
  }, []);

  const loading = load.kind === "loading";
  return (
    <div className="h-full overflow-y-auto [scrollbar-width:thin]">
      <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-4 px-1 pt-3 pb-10">
        <h1 className="sr-only">{m.title}</h1>
        {imagesOff && (
          <p role="note" className="rounded-[14px] border border-border px-4 py-3 text-[13px] leading-[19px] text-muted-foreground">
            {format(m.notInstalled, { reason: imagesOff })}
          </p>
        )}
        {load.kind === "error" && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-[14px] border border-border px-4 py-3 text-[13px] text-muted-foreground">
            <span className="flex-1">{images.length ? m.partial : m.failed}</span>
            <button
              type="button"
              onClick={() => setAttempt((a) => a + 1)}
              className="rounded-full border border-border px-3 py-[6px] text-[12.5px] font-medium text-foreground hover:bg-accent"
            >
              {msgs.app.image.live.retry}
            </button>
          </div>
        )}

        {images.length === 0 && loading && <Skeleton label={m.loading} />}
        {images.length === 0 && load.kind === "ready" && <Empty canCreate={!imagesOff} />}

        {images.length > 0 && (
          <>
            <p className="px-1 text-[12.5px] text-muted-foreground" aria-live="polite">
              {loading ? m.loading : format(m.count, { count: images.length })}
            </p>
            <ul ref={gridRef} aria-label={m.title} className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
              {images.map((img, i) => (
                <li key={img.id}>
                  <HistoryTile image={img} index={i} onOpen={() => {
                      openedAt.current = i;
                      setOpenId(img.id);
                    }} />
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <Viewer
        image={open}
        sessionTitle={open ? (store.sessions.find((s) => s.id === open.sessionId)?.title ?? null) : null}
        onClose={() => setOpenId(null)}
        onAdded={added}
        onRemoved={removed}
        onShow={setOpenId}
        returnFocus={returnFocus}
      />
    </div>
  );
}

function useDate() {
  const locale = useLocale();
  return useMemo(
    () => new Intl.DateTimeFormat(locale === "km" ? "km-KH" : "en", { dateStyle: "medium", timeStyle: "short" }),
    [locale],
  );
}

function HistoryTile({ image, index, onOpen }: { image: ImageDto; index: number; onOpen: () => void }) {
  const m = useMessages().app.image.history;
  const date = useDate();
  const when = date.format(new Date(image.createdAt));
  return (
    <motion.button
      type="button"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: DUR.base, ease: EASE, delay: Math.min(index, 12) * 0.02 }}
      onClick={onOpen}
      aria-label={format(m.tileLabel, { prompt: image.prompt, date: when })}
      className={cn(
        "group relative block aspect-square w-full overflow-hidden rounded-[16px] bg-accent outline-none",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        image.kind === "BG_REMOVED" && "bg-[repeating-conic-gradient(var(--accent)_0_25%,transparent_0_50%)] bg-[length:16px_16px]",
      )}
    >
      <Image
        src={image.url}
        alt=""
        fill
        loading="lazy"
        sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 260px"
        unoptimized
        className="object-cover transition-transform duration-240 ease-out group-hover:scale-[1.03] motion-reduce:transition-none"
      />
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-x-0 bottom-0 flex flex-col gap-0.5 bg-gradient-to-t from-black/75 to-transparent px-3 pt-8 pb-2.5 text-left text-white",
          "opacity-0 transition-opacity duration-160 group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none",
        )}
      >
        <span className="line-clamp-2 text-[12.5px] leading-[16px] font-medium">{image.prompt}</span>
        <span className="text-[11px] text-white/75">{when}</span>
      </span>
    </motion.button>
  );
}

function Skeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="aspect-square animate-pulse rounded-[16px] bg-accent motion-reduce:animate-none" />
      ))}
    </div>
  );
}

function Empty({ canCreate }: { canCreate: boolean }) {
  const m = useMessages().app.image.history;
  return (
    <div className="flex flex-col items-center gap-3 px-4 pt-[12vh] text-center">
      <Icon name="img-images" size={28} className="text-icon" />
      <h2 className="text-[18px] font-semibold text-foreground">{m.emptyTitle}</h2>
      <p className="max-w-[420px] text-[13.5px] leading-[20px] text-muted-foreground">{canCreate ? m.emptyHint : m.emptyOff}</p>
      <Link
        href="/image"
        className="mt-1 rounded-full bg-foreground px-4 py-2 text-[13px] font-medium text-background transition-opacity hover:opacity-90"
      >
        {m.create}
      </Link>
    </div>
  );
}

const actionClass = cn(
  "flex min-w-0 items-center justify-center gap-[6px] rounded-[14px] border border-border px-3 py-[10px]",
  "text-center text-[12.5px] leading-[16px] font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
  "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
);

/** One picture, large: full prompt, open its session, download, remove background, variations, delete. */
function Viewer({
  image,
  sessionTitle,
  onClose,
  onAdded,
  onRemoved,
  onShow,
  returnFocus,
}: {
  image: ImageDto | null;
  sessionTitle: string | null;
  onClose: () => void;
  onAdded: (images: ImageDto[]) => void;
  onRemoved: (id: string) => void;
  onShow: (id: string) => void;
  returnFocus: () => HTMLElement | boolean;
}) {
  const msgs = useMessages();
  const m = msgs.app.image.history;
  const g = msgs.app.image.gallery;
  const store = useImages();
  const status = useOptionalStatus();
  const date = useDate();
  const [busy, setBusy] = useState<Busy>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<ImageDto | null>(image);
  // Keep the last picture on screen while the dialog closes; reset the per-picture state when it changes.
  if (image && image.id !== shown?.id) {
    setShown(image);
    setConfirming(false);
    setError(null);
  }
  const img = image ?? shown;

  const runJob = async (label: "variations" | "bg", start: () => Promise<{ jobId: string }>) => {
    if (!img) return;
    setBusy({ label, progress: 0 });
    setError(null);
    try {
      const { jobId } = await start();
      const job = await followJob(jobId, (progress) => setBusy({ label, progress }));
      const made = (job?.result as { images?: ImageDto[] } | null)?.images ?? [];
      if (job?.status === "SUCCEEDED" && made.length) {
        onAdded(made);
        if (label === "bg") onShow(made[0].id);
      } else setError(format(msgs.app.image.live.failed, { reason: job?.error ?? "" }));
    } catch (e) {
      setError(setupErrorOf(msgs.app.setup, e, status) ?? (e instanceof ApiError ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!img) return;
    try {
      await api.del(`/api/images/${img.id}`);
      onRemoved(img.id);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  };

  const canBg = (store.features?.bgRemoval ?? false) && img?.kind !== "BG_REMOVED";
  const canVary = (store.features?.images ?? false) && img?.kind !== "BG_REMOVED";

  return (
    <Dialog.Root open={!!image} onOpenChange={(o) => !o && !busy && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop
          className={cn(
            "fixed inset-0 z-50 bg-black/40 dark:bg-black/60",
            "transition-opacity duration-240 ease-out data-ending-style:duration-160",
            "data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none",
          )}
        />
        <Dialog.Popup
          finalFocus={returnFocus}
          className={cn(
            "fixed inset-0 z-50 m-auto flex max-h-[calc(100dvh-48px)] w-[min(980px,calc(100vw-48px))] flex-col overflow-hidden bg-background text-foreground shadow-2xl outline-none md:flex-row",
            "h-fit rounded-[24px] ring-1 ring-foreground/10",
            "max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:overflow-y-auto max-sm:rounded-none max-sm:ring-0",
            "transition-[opacity,transform] duration-240 ease-out data-ending-style:duration-160",
            "data-starting-style:scale-[0.98] data-starting-style:opacity-0 data-ending-style:scale-[0.98] data-ending-style:opacity-0",
            "motion-reduce:transition-none",
          )}
        >
          {img && (
            <>
              <div className="flex min-h-0 flex-1 items-center justify-center bg-foreground/[0.04] p-4 max-sm:flex-none max-sm:pt-[max(16px,env(safe-area-inset-top))]">
                <Image
                  key={img.id}
                  src={img.url}
                  alt={img.prompt}
                  width={img.width}
                  height={img.height}
                  unoptimized
                  className={cn(
                    "h-auto max-h-[calc(100dvh-120px)] w-auto max-w-full rounded-[16px] object-contain max-sm:max-h-[52dvh]",
                    img.kind === "BG_REMOVED" && "bg-[repeating-conic-gradient(var(--accent)_0_25%,transparent_0_50%)] bg-[length:16px_16px]",
                  )}
                />
              </div>
              <div className="flex w-full shrink-0 flex-col gap-3 overflow-y-auto p-5 pb-24 md:w-[320px] md:pb-5">
                <div className="flex items-start gap-2">
                  <Dialog.Title className="flex-1 text-[16px] font-semibold tracking-[-0.08px]">{g.selected}</Dialog.Title>
                  <Dialog.Close
                    aria-label={msgs.common.close}
                    aria-disabled={!!busy}
                    className="-mt-1 -mr-1 flex size-9 shrink-0 items-center justify-center rounded-full text-icon transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-disabled:opacity-50"
                  >
                    <X className="size-[18px]" aria-hidden />
                  </Dialog.Close>
                </div>
                <Dialog.Description className="text-[13px] leading-[19px] whitespace-pre-wrap text-foreground-secondary">
                  {img.prompt}
                </Dialog.Description>
                <p className="text-[12px] text-muted-foreground">
                  {date.format(new Date(img.createdAt))} · {img.width}×{img.height}
                  {sessionTitle ? ` · ${sessionTitle}` : ""}
                </p>

                <Link href={`/image?s=${img.sessionId}`} className={cn(actionClass, "w-full")}>
                  <ArrowUpRight className="size-[15px]" aria-hidden />
                  {m.openSession}
                </Link>
                <div className="grid grid-cols-2 gap-2">
                  <a href={img.url} download={`lumen-${img.id}.png`} className={actionClass}>
                    <Icon name="img-download" size={15} />
                    {g.download}
                  </a>
                  {canVary && (
                    <button type="button" aria-disabled={!!busy} onClick={() => !busy && void runJob("variations", () => api.post(`/api/images/${img.id}/variations`, { count: 2 }))} className={actionClass}>
                      <Icon name="img-layers" size={15} />
                      {g.variations}
                    </button>
                  )}
                  {canBg && (
                    <button type="button" aria-disabled={!!busy} onClick={() => !busy && void runJob("bg", () => api.post(`/api/images/${img.id}/remove-background`))} className={actionClass}>
                      <Icon name="img-eraser" size={15} />
                      {g.removeBg}
                    </button>
                  )}
                  <button type="button" aria-disabled={!!busy} onClick={() => !busy && setConfirming(true)} aria-expanded={confirming} className={actionClass}>
                    <Icon name="img-x" size={15} />
                    {msgs.app.image.live.deleteImage}
                  </button>
                </div>

                {busy && (
                  <p role="status" className="text-[12.5px] text-muted-foreground">
                    {format(busy.label === "bg" ? m.workingBg : m.workingVariations, { percent: Math.round(busy.progress * 100) })}
                  </p>
                )}
                {error && <p role="alert" className="text-[12.5px] text-destructive">{error}</p>}
                {confirming && (
                  <div role="group" aria-label={m.deleteConfirm} className="flex flex-col gap-2 rounded-[14px] border border-border p-3">
                    <p className="text-[12.5px] text-foreground">{m.deleteConfirm}</p>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setConfirming(false)} className={cn(actionClass, "flex-1")}>
                        {m.cancel}
                      </button>
                      <button
                        type="button"
                        autoFocus
                        onClick={() => void remove()}
                        className={cn(actionClass, "flex-1 border-destructive/40 text-destructive hover:bg-destructive/10")}
                      >
                        {m.delete}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
