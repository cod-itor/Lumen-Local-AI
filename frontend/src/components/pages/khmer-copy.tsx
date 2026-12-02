"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useFeatureText } from "@/components/app/setup-notice";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { makeKhmerCopy } from "@/lib/pages/khmer-copy";
import { useSession } from "@/lib/session";
import type { PageDto } from "@/types/api";

const DISMISS = "lumen-khmer-copy-dismissed";
const dismissed = (id: string) => {
  try {
    return (localStorage.getItem(DISMISS) ?? "").split(",").includes(id);
  } catch {
    return false;
  }
};
const dismiss = (id: string) => {
  try {
    const all = (localStorage.getItem(DISMISS) ?? "").split(",").filter(Boolean);
    localStorage.setItem(DISMISS, [...all.filter((x) => x !== id), id].slice(-50).join(","));
  } catch {
    // storage blocked: the banner comes back next time
  }
};

/**
 * Make a Khmer copy (ticket s4 part E): the menu item's action, the banner on a finished page asked for in Khmer (or
 * when answers are set to Khmer / both), and the progress line with Stop. Translation off: disabled with its reason.
 */
export function useKhmerCopy(pageId: string, title: string, page: PageDto | null, busy: boolean) {
  const m = useMessages().pages.importFile;
  const router = useRouter();
  const { me } = useSession();
  const off = useFeatureText("translation");
  const [progress, setProgress] = useState<{ n: number; total: number } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [hidden, setHidden] = useState(() => dismissed(pageId));
  const abort = useRef<AbortController | null>(null);

  const start = async () => {
    if (progress || off) return;
    const ctl = new AbortController();
    abort.current = ctl;
    setNote(null);
    setProgress({ n: 0, total: 0 });
    const r = await makeKhmerCopy(pageId, title, m.khmerCopyTitle, (n, total) => setProgress({ n, total }), ctl.signal);
    setProgress(null);
    if (r.ok) {
      router.push(`/pages/${r.page.id}`);
      return;
    }
    setNote(
      r.code === "tooLong" ? m.khmerCopyTooLong
      : r.code === "empty" ? m.khmerCopyEmpty
      : r.code === "translationOff" ? off ?? m.khmerCopyFailed
      : r.code === "stopped" ? null
      : m.khmerCopyFailed,
    );
  };
  const stop = () => abort.current?.abort();

  const kmRequest = page?.writing?.plan?.requestLanguage === "KM";
  const kmAnswers = me?.settings.outputLanguage === "KM" || me?.settings.outputLanguage === "BOTH";
  const finished = !!page && !busy && !!page.content.trim() && page.origin !== "TRANSLATION";
  const banner = finished && (kmRequest || kmAnswers) && !hidden;

  const pill = "rounded-full px-2.5 py-1 text-[12.5px] font-medium hover:bg-accent disabled:opacity-40";
  const ui = (
    <>
      {progress && (
        <div role="status" className="mb-2 flex items-center gap-2.5 rounded-[14px] bg-foreground/[0.04] px-3 py-2 text-[13px] text-foreground-secondary">
          <span className="min-w-0 flex-1">{progress.total ? format(m.khmerCopyProgress, { n: progress.n, total: progress.total }) : m.khmerCopyMaking}</span>
          <button type="button" onClick={stop} className={pill}>
            {m.khmerCopyStop}
          </button>
        </div>
      )}
      {!progress && banner && (
        <div role="status" className="mb-2 flex flex-wrap items-center gap-2 rounded-[14px] bg-brand-blue-soft px-3 py-2 text-[13px] text-foreground-secondary">
          <span className="min-w-0 flex-1">{off ?? m.khmerCopyBanner}</span>
          <button type="button" disabled={!!off} onClick={() => void start()} className={`${pill} bg-primary-fill`}>
            {m.khmerCopyAction}
          </button>
          <button
            type="button"
            onClick={() => {
              dismiss(pageId);
              setHidden(true);
            }}
            className={pill}
          >
            {m.khmerCopyDismiss}
          </button>
        </div>
      )}
      {note && (
        <div role="status" className="mb-2 flex items-center gap-2 rounded-[14px] bg-brand-orange-soft px-3 py-2 text-[13px] text-foreground-secondary">
          <span className="min-w-0 flex-1">{note}</span>
          <button type="button" aria-label="×" onClick={() => setNote(null)} className="rounded-full px-1.5 text-[15px] leading-none text-icon hover:bg-accent">
            ×
          </button>
        </div>
      )}
    </>
  );
  return { start, running: !!progress, off, ui };
}
