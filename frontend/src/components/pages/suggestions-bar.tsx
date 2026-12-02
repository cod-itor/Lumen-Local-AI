"use client";

import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useState } from "react";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import {
  accept,
  canRetry,
  clearAskNote,
  discardStale,
  focusProposal,
  focusStep,
  forgetAsk,
  insertStale,
  placeStored,
  reject,
  retryProposal,
  stopAsk,
  useAsk,
  askNow,
} from "@/lib/pages/actions";
import type { PageState } from "@/lib/pages/store";
import type { PageEditorHandle } from "@/lib/pages/types";
import { useSession } from "@/lib/session";
import type { PageProposalDto } from "@/types/api";
import { openAsk } from "./ask-menu";

const isApple = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * The page's side of Ask Lumen: the suggestion widgets' texts and buttons, proposals placed after a reload, and the
 * shortcuts (Cmd+J ask, Cmd+Enter / Cmd+Shift+Enter accept / reject, Alt+] / Alt+[ next / previous, Cmd+. stop; Esc
 * never stops Lumen).
 */
export function AskHost({ pageId, editor, st }: { pageId: string; editor: PageEditorHandle | null; st: PageState }) {
  const all = useMessages();
  const s = all.pages.suggestions;
  const { provider } = useSession();
  const ready = st.mode === "ready" && !!st.page && !!editor;

  useEffect(() => {
    if (!editor) return;
    editor.setAiUi({
      label: s.label,
      accept: s.accept,
      reject: s.reject,
      tryAgain: s.tryAgain,
      canRetry: (id) => !!provider && canRetry(pageId, id),
      notes: (p) => notesOf(p, s),
      onAction: (id, action) => {
        if (action === "accept") void accept(pageId, [id]);
        else if (action === "reject") void reject(pageId, id);
        else if (provider) void retryProposal(pageId, provider, id, all.pages.writing.here);
      },
    });
  }, [editor, pageId, provider, s, all.pages.writing.here]);

  useEffect(() => {
    if (ready) void placeStored(pageId);
  }, [ready, pageId]);
  useEffect(() => () => forgetAsk(pageId), [pageId]);

  useEffect(() => {
    if (!editor) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const mod = isApple() ? e.metaKey : e.ctrlKey;
      const focus = askNow(pageId).focus;
      if (mod && !e.shiftKey && e.key.toLowerCase() === "j") {
        e.preventDefault();
        openAsk(pageId);
      } else if (mod && e.key === "Enter" && focus) {
        e.preventDefault();
        if (e.shiftKey) void reject(pageId, focus);
        else void accept(pageId, [focus]);
      } else if (mod && e.key === "Backspace" && focus) {
        e.preventDefault();
        void reject(pageId, focus);
      } else if (e.altKey && !mod && e.key === "F10") {
        // Alt+F10: focus the toolbar (arrow keys inside).
        const tb = document.querySelector<HTMLElement>('[role="toolbar"] [data-tb][tabindex="0"]') ?? document.querySelector<HTMLElement>('[role="toolbar"] [data-tb]');
        if (!tb) return;
        e.preventDefault();
        tb.focus();
      } else if (e.altKey && !mod && (e.code === "BracketRight" || e.code === "BracketLeft")) {
        if (!askNow(pageId).pending.length) return;
        e.preventDefault();
        focusStep(pageId, e.code === "BracketRight" ? 1 : -1);
      } else if (mod && e.key === ".") {
        if (!askNow(pageId).running) return;
        e.preventDefault();
        void stopAsk(pageId);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editor, pageId]);
  return null;
}

type SuggestionTexts = ReturnType<typeof useMessages>["pages"]["suggestions"];
function notesOf(p: PageProposalDto, s: SuggestionTexts): string[] {
  const map: Record<string, string> = {
    LINKS_REMOVED: s.noteLinksSome,
    MACHINE_TRANSLATED: s.noteMachine,
    TRUNCATED: s.noteTruncated,
    REPEATS: s.noteRepeats,
    CHANGED_A_LOT: s.noteChangedALot,
    SHORT: s.noteShort,
    NO_SOURCES: s.noteNoSources,
  };
  return p.warnings.map((w) => map[w]).filter(Boolean);
}

/** Under the toolbar: Lumen at work, the suggestions to decide on, a note, and "Could not place". */
export function SuggestionsBar({ pageId }: { pageId: string }) {
  const all = useMessages();
  const s = all.pages.suggestions;
  const m = all.pages.askMenu;
  const e = all.pages.errors;
  const ask = useAsk(pageId);
  const [acted, setAnnounce] = useState("");
  const [copied, setCopied] = useState<string | null>(null);

  const n = ask.pending.length;
  const at = Math.max(0, ask.pending.findIndex((p) => p.id === ask.focus));

  const announce = n ? s.announceArrived : acted;

  const errorText = (() => {
    const er = ask.error;
    if (!er) return null;
    switch (er.code) {
      case "review": return m.decideFirst;
      case "busy": return e.busy;
      case "aiDown": return e.aiDown;
      case "noModel": return e.noModel;
      case "translationOff": return e.translationOff;
      case "rateLimited": return m.rateLimited;
      case "tooBigPage": return m.pageFull;
      case "tooMuch": return format(m.tooMuch, { n: er.n ?? "…" });
      case "noCodeOrTables": return m.noCodeOrTables;
      case "empty": return m.empty;
      default: return e.generic;
    }
  })();
  const info = errorText ?? ask.note ?? (ask.unchanged && !n && !ask.running ? `${s.noChange}. ${s.noChangeDetail}` : null);
  if (!ask.running && !n && !info && !ask.stale.length) return <span className="sr-only" aria-live="polite">{announce}</span>;

  const pill = "rounded-full px-2.5 py-1 text-[12.5px] font-medium hover:bg-accent disabled:opacity-40 pointer-coarse:min-h-10 pointer-coarse:px-3.5";
  const copy = async (p: PageProposalDto) => {
    try {
      await navigator.clipboard.writeText(p.text);
      setCopied(p.id);
    } catch {
      // clipboard blocked
    }
  };

  return (
    <div className="flex w-[min(760px,calc(100%-8px))] flex-col gap-1.5 pt-1.5">
      <span className="sr-only" aria-live="polite">{announce}</span>
      {ask.running && (
        <div role="status" className="glass flex items-center gap-2 rounded-[14px] px-3 py-1.5 text-[13px]">
          <span className="lumen-dots inline-flex gap-[3px]" aria-hidden>
            <i className="size-1 animate-pulse rounded-full bg-subtle" />
            <i className="size-1 animate-pulse rounded-full bg-subtle [animation-delay:150ms]" />
            <i className="size-1 animate-pulse rounded-full bg-subtle [animation-delay:300ms]" />
          </span>
          <span className="min-w-0 flex-1 truncate text-foreground-secondary">
            {ask.running.total > 1
              ? format(m.running, { label: ask.running.label, n: ask.running.part, total: ask.running.total })
              : format(m.runningOne, { label: ask.running.label })}
          </span>
          <button type="button" onClick={() => void stopAsk(pageId)} className={pill}>
            {m.stop}
          </button>
        </div>
      )}
      {n > 0 && (
        <div role="group" aria-label={s.label} className="glass flex flex-wrap items-center gap-1 rounded-[14px] px-2 py-1 text-[13px]">
          <button type="button" onClick={() => focusProposal(pageId, ask.pending[at].id)} className="rounded-full px-1.5 py-1 font-medium hover:bg-accent">
            {n === 1 ? s.countOne : format(s.count, { n })}
          </button>
          {n > 1 && (
            <>
              <span className="text-muted-foreground">· {format(s.of, { n: at + 1, total: n })}</span>
              <button type="button" aria-label={s.previous} title={s.previous} onClick={() => focusStep(pageId, -1)} className="flex size-7 items-center justify-center rounded-full hover:bg-accent pointer-coarse:size-10">
                <ChevronLeft className="size-4" />
              </button>
              <button type="button" aria-label={s.next} title={s.next} onClick={() => focusStep(pageId, 1)} className="flex size-7 items-center justify-center rounded-full hover:bg-accent pointer-coarse:size-10">
                <ChevronRight className="size-4" />
              </button>
            </>
          )}
          <span className="flex-1" />
          <button
            type="button"
            disabled={!!ask.running}
            onClick={() => void accept(pageId, ask.pending.map((p) => p.id)).then(() => setAnnounce(s.announceAccepted))}
            className={`${pill} bg-primary-fill`}
          >
            {n > 1 ? s.acceptAll : s.accept}
          </button>
          <button
            type="button"
            disabled={!!ask.running}
            onClick={() => void reject(pageId, ask.pending.map((p) => p.id)).then(() => setAnnounce(s.announceRejected))}
            className={pill}
          >
            {n > 1 ? s.rejectAll : s.reject}
          </button>
        </div>
      )}
      {info && (
        <div role="status" className="glass flex items-start gap-2 rounded-[14px] px-3 py-2 text-[13px] text-foreground-secondary">
          <span className="min-w-0 flex-1">{info}</span>
          <button type="button" aria-label={m.close} onClick={() => clearAskNote(pageId)} className="shrink-0 rounded-full p-0.5 text-icon hover:bg-accent">
            <X className="size-3.5" />
          </button>
        </div>
      )}
      {ask.stale.length > 0 && (
        <div role="region" aria-label={s.couldNotPlace} className="glass flex flex-col gap-2 rounded-[14px] px-3 py-2.5 text-[13px]">
          <div>
            <p className="font-medium">{s.couldNotPlace}</p>
            <p className="text-[12.5px] text-muted-foreground">{s.couldNotPlaceDetail}</p>
          </div>
          {ask.stale.map((p) => (
            <div key={p.id} className="flex flex-col gap-1.5 rounded-[10px] bg-foreground/[0.04] p-2">
              <p className="line-clamp-3 text-[12.5px] whitespace-pre-line text-foreground-secondary">{p.text}</p>
              <div className="flex flex-wrap gap-1">
                <button type="button" onClick={() => void copy(p)} className={pill}>
                  {copied === p.id ? s.copied : s.copy}
                </button>
                <button type="button" onMouseDown={(ev) => ev.preventDefault()} onClick={() => void insertStale(pageId, p.id)} className={pill}>
                  {s.insertAtCursor}
                </button>
                <button type="button" onClick={() => void discardStale(pageId, p.id)} className={pill}>
                  {s.discard}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
