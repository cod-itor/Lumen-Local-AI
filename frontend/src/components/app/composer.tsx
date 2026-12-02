"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useId, useRef, useState } from "react";
import { Square } from "lucide-react";
import { Icon } from "@/components/icon";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { ACCEPT } from "@/lib/documents";
import { featureState, SETUP_LABELS, useOptionalStatus } from "@/lib/status";
import { cn } from "@/lib/utils";
import { useVoice } from "@/lib/voice/use-voice";
import { DUR, EASE } from "@/lib/motion";
import { RulesButton } from "@/components/rules/rules-button";
import { clearDraft, loadDraft, saveDraft } from "@/lib/drafts";

type PendingDraft = { current: { key: string; text: string } | null };
/** Write a debounced draft now (chat switch, unmount, page hide). */
function flushDraft(pending: PendingDraft) {
  const p = pending.current;
  if (!p) return;
  pending.current = null;
  saveDraft(p.key, p.text);
}


/**
 * Figma "Composer": glass input with tools row (+, rules, mic, send). Web search has no button (owner): chats always
 * search when the feature is ready; the person turns it off in the Rules panel ("Web search"), applied on the server.
 * Static for now: `onSubmit` receives the text; wire it to the API later.
 *
 * Voice mode (mic button, FRONTEND.md §10): streams the microphone to the voice relay; the "Recording" row shows
 * live level bars and the partial transcript, each final sentence is appended to the input. Clicking the mic again
 * (or Escape) stops. Outside the app shell (landing page) the mic is decorative; it is hidden when voice is off.
 */
export function Composer({
  placeholder: placeholderProp,
  className,
  searchWeb = true,
  leading,
  onSubmit,
  onVoiceChange,
  attach = true,
  attachIcon = "plus",
  attachLabel: attachLabelProp,
  onAttach,
  busy = false,
  canSend = true,
  waiting = false,
  cannotSendReason,
  restore,
  onStop,
  onFiles,
  onValueChange,
  draftKey,
}: {
  placeholder?: string;
  className?: string;
  /** Turns from this composer may search the web (general chats); false for Documents, Image, Learn. */
  searchWeb?: boolean;
  /** Extra chips in the tools row (e.g. the Documents file picker). */
  leading?: React.ReactNode;
  /** Return false when nothing was sent: the text stays in the field. */
  onSubmit?: (text: string, options: { webSearch: boolean }) => boolean | void;
  /** A reply is being generated: Enter does nothing and the send button becomes Stop. */
  busy?: boolean;
  /**
   * false while nothing can be sent (no usable model, a feature off, still loading): the send button is disabled and
   * Enter keeps the text. The page shows why (e.g. ModelNotice).
   */
  canSend?: boolean;
  /**
   * Nothing can be sent only because the session and the status are still loading (e.g. right after coming back from
   * Settings). The composer says so, and a message sent meanwhile goes out by itself once `canSend` turns true.
   */
  waiting?: boolean;
  /** Why nothing can be sent (the text of the notice on the page), read out with the disabled Send button. */
  cannotSendReason?: string | null;
  /** Put text back in the field (a send that was refused before anything was saved); a new `key` applies it again. */
  restore?: { text: string; key: number } | null;
  onStop?: () => void;
  onVoiceChange?: (listening: boolean) => void;
  /** false: no attach button (Documents: "Upload material" in the sidebar is the one upload control). */
  attach?: boolean;
  /** Icon name in /public/icons for the attach button (Documents: "doc-clip", Image: "img-imgplus"). */
  attachIcon?: string;
  attachLabel?: string;
  /** Attach button action (Documents: open the file picker). */
  onAttach?: () => void;
  /**
   * General chat: files chosen with the attach button, dropped on the composer or pasted. They go to Documents (the
   * chat never answers about a file); the typed text stays in the field.
   */
  onFiles?: (files: File[]) => void;
  /** The text in the field as it changes (the attach flow carries it to Documents). */
  onValueChange?: (value: string) => void;
  /**
   * Keep unsent text on this device under this key (chat id, or "new" on /chat). Read after mount, saved shortly after
   * typing stops, removed on send and on log out. `restore` wins over a saved draft.
   */
  draftKey?: string;
}) {
  const msgs = useMessages();
  const m = msgs.app.composer;
  const placeholder = placeholderProp ?? m.placeholder;
  const attachLabel = attachLabelProp ?? m.addAttachment;
  const [value, setValue] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  useEffect(() => {
    onValueChange?.(value);
  }, [value, onValueChange]);
  const ref = useRef<HTMLTextAreaElement>(null);
  const sendReasonId = useId();
  const status = useOptionalStatus();
  const voiceShown = status === null || status.features?.voice === true;
  // Only once the status says search is ready (not installed / not running: the chat answers without it).
  const webReady = featureState(status, "webSearch") === "ready";
  const voice = useVoice((text) => setValue((v) => (v ? `${v} ${text}` : text)));
  const listening = voice.state !== "idle";
  const interim = voice.partial;
  // Khmer speech heard while Khmer voice input is not installed (non-fatal: listening goes on).
  const voiceNote =
    voice.notice === "KHMER_MISSING" ? format(msgs.app.setup.voiceKhmerHeard, { tick: SETUP_LABELS.voiceKhmer }) : null;

  useEffect(() => {
    onVoiceChange?.(listening);
  }, [listening, onVoiceChange]);

  // A refused send gives the text back, unless something new was typed meanwhile. Applied while rendering (once per
  // `restore.key`), not in an effect.
  const [restoredKey, setRestoredKey] = useState<number | null>(null);
  if (restore && restore.key !== restoredKey) {
    setRestoredKey(restore.key);
    if (restore.text && !value.trim()) setValue(restore.text);
  }

  // Draft per chat: read after mount (the server render has no storage), saved 400 ms after the last change.
  const pendingDraft = useRef<{ key: string; text: string } | null>(null);
  const loadedDraftKey = useRef<string | null>(null);
  // Saving starts only once the loaded text is in `value` (state, so it lands in the same render): an empty first
  // render (or React's dev double effects) never overwrites a saved draft.
  const [draftReady, setDraftReady] = useState<string | null>(null);
  useEffect(() => {
    if (!draftKey) return;
    flushDraft(pendingDraft);
    const saved = loadDraft(draftKey);
    const first = loadedDraftKey.current === null;
    loadedDraftKey.current = draftKey;
    // Storage is read after mount, so the server render and the first client render match.
    setValue((v) => (first && v.trim() ? v : saved));
    setDraftReady(draftKey);
  }, [draftKey]);
  useEffect(() => {
    if (!draftKey || draftReady !== draftKey) return;
    pendingDraft.current = { key: draftKey, text: value };
    const timer = window.setTimeout(() => flushDraft(pendingDraft), 400);
    return () => window.clearTimeout(timer);
  }, [value, draftKey, draftReady]);
  useEffect(() => {
    if (!draftKey) return;
    const onHide = () => flushDraft(pendingDraft);
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      flushDraft(pendingDraft);
    };
  }, [draftKey]);

  const startVoice = () => {
    if (status === null) return; // static composer (landing page)
    void voice.start();
  };

  const stopVoice = () => {
    voice.stop();
    ref.current?.focus();
  };

  // Sent while still loading: queued, and sent once loading ends (no second click). Dropped when loading ends with a
  // real reason not to send (no model, a stopped service): the page shows that reason, and the text stays.
  const [queued, setQueued] = useState(false);
  if (queued && !waiting && !canSend) setQueued(false);

  const submit = () => {
    if (!canSend) {
      if (waiting && (value.trim() || interim)) setQueued(true);
      return; // nothing can be sent right now: keep the text (and keep listening)
    }
    setQueued(false);
    const text = [value.trim(), listening ? interim : ""].filter(Boolean).join(" ");
    if (listening) voice.stop();
    if (!text || busy) return;
    // The Rules panel's "Web search" switch is applied on the server; here only "may this turn search at all".
    if (onSubmit?.(text, { webSearch: searchWeb && webReady }) === false) {
      setValue(text); // not sent: keep what was typed, with the partial voice text
      return;
    }
    setValue("");
    if (draftKey) {
      pendingDraft.current = null;
      clearDraft(draftKey);
    }
  };

  const submitRef = useRef(submit);
  useEffect(() => {
    submitRef.current = submit;
  });
  useEffect(() => {
    if (queued && canSend && !busy) submitRef.current();
  }, [queued, canSend, busy]);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onClick={() => ref.current?.focus()}
      onKeyDown={(e) => {
        if (e.key === "Escape" && listening) {
          e.preventDefault();
          stopVoice();
        }
      }}
      onDragEnter={
        onFiles &&
        ((e) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          dragDepth.current += 1;
          setDragging(true);
        })
      }
      onDragOver={
        onFiles &&
        ((e) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        })
      }
      onDragLeave={
        onFiles &&
        (() => {
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDragging(false);
        })
      }
      onDrop={
        onFiles &&
        ((e) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          onFiles(Array.from(e.dataTransfer.files));
        })
      }
      className={cn(
        "glass relative flex w-full cursor-text flex-col rounded-[28px] py-[14px] pr-3 pl-4 transition-shadow focus-within:shadow-[var(--shadow-glass-value),0_0_0_3px_var(--brand-blue-soft)]",
        className,
      )}
    >
      {onFiles && (
        <>
          <input
            ref={fileInput}
            type="file"
            multiple
            accept={ACCEPT}
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              if (files.length) onFiles(files);
            }}
          />
          <AnimatePresence>
            {dragging && (
              <motion.div
                key="drop"
                aria-hidden
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: DUR.fast, ease: EASE }}
                className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-0.5 rounded-[28px] border-[1.5px] border-dashed border-brand-orange-line bg-background/90 px-4 text-center"
              >
                <span className="text-[14px] font-medium text-foreground">{msgs.app.chat.attach.dropTitle}</span>
                <span className="text-[12px] text-muted-foreground">{format(msgs.app.chat.attach.dropHint, { mb: 25 })}</span>
              </motion.div>
            )}
          </AnimatePresence>
        </>
      )}
      <AnimatePresence initial={false}>
        {listening && (
          <motion.div
            key="recording"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: DUR.base, ease: EASE }}
            className="overflow-hidden"
          >
            <div role="status" aria-live="polite" className="flex items-center gap-[10px] pb-[10px]">
              <LevelBars level={voice.level} />
              <span className="shrink-0 text-[13px] font-medium whitespace-nowrap text-muted-foreground">
                {voice.state === "connecting" ? m.voiceConnecting : m.listening}
              </span>
              <span className="min-w-0 truncate text-[13px] text-placeholder">{interim}</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {/* Always in the DOM so screen readers announce the text when it appears (only the text changes). */}
      <p role="status" className={cn("text-[12.5px] leading-[18px] text-muted-foreground", voiceNote && "pb-[10px]")}>
        {voiceNote}
      </p>
      {/* Still loading: say so (after a short delay, so a quick load shows nothing). */}
      <p role="status" className="text-[12.5px] leading-[18px] text-muted-foreground">
        {waiting && !canSend && (
          <motion.span
            className="block pb-[10px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: queued ? 0 : 0.4, duration: DUR.base }}
          >
            {queued ? m.sendWhenReady : m.gettingReady}
          </motion.span>
        )}
      </p>
      {!canSend && (cannotSendReason || waiting) && (
        <span id={sendReasonId} className="sr-only">
          {cannotSendReason ?? m.gettingReady}
        </span>
      )}

      <textarea
        ref={ref}
        data-composer=""
        rows={1}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onPaste={
          onFiles &&
          ((e) => {
            const files = Array.from(e.clipboardData?.files ?? []);
            if (files.length === 0) return; // plain text pastes as usual
            e.preventDefault();
            onFiles(files);
          })
        }
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        className="field-sizing-content max-h-40 w-full resize-none bg-transparent text-[15.5px] leading-[normal] text-foreground outline-none placeholder:text-placeholder"
      />
      <div className="mt-[10px] flex w-full items-center gap-[6px]">
        {attach && (
          <button
            type="button"
            aria-label={onFiles && !onAttach ? (attachLabelProp ?? msgs.app.chat.attach.button) : attachLabel}
            title={onFiles && !onAttach ? (attachLabelProp ?? msgs.app.chat.attach.button) : undefined}
            onClick={onAttach ?? (onFiles ? () => fileInput.current?.click() : undefined)}
            className="flex size-[34px] items-center justify-center rounded-[17px] text-icon transition-colors hover:bg-accent"
          >
            <Icon name={attachIcon} size={18} />
          </button>
        )}
        {status && <RulesButton />}
        {leading}
        <div className="h-px min-w-px flex-1" />
        {voice.error && (
          <span role="alert" className="max-w-[45%] truncate text-[12px] text-destructive" title={m.voiceErrors[voice.error]}>
            {m.voiceErrors[voice.error]}
          </span>
        )}
        {voiceShown && (
        <motion.button
          type="button"
          aria-label={listening ? m.stopVoice : m.voiceInput}
          aria-pressed={listening}
          whileTap={{ scale: 0.92 }}
          onClick={(e) => {
            e.stopPropagation();
            if (listening) stopVoice();
            else startVoice();
          }}
          className={cn(
            "flex size-[34px] items-center justify-center rounded-[17px] transition-colors",
            listening
              ? "bg-destructive/14 text-destructive hover:bg-destructive/20"
              : "text-icon hover:bg-accent",
          )}
        >
          <Icon name="mic" size={17} />
        </motion.button>
        )}
        {busy ? (
          <motion.button
            type="button"
            aria-label={m.stop}
            whileTap={{ scale: 0.92 }}
            onClick={(e) => {
              e.stopPropagation();
              onStop?.();
            }}
            className="bg-primary-fill flex size-9 items-center justify-center rounded-[18px]"
          >
            <Square size={13} fill="currentColor" strokeWidth={0} />
          </motion.button>
        ) : (
          <motion.button
            type="submit"
            aria-label={m.send}
            aria-disabled={!canSend || undefined}
            aria-describedby={!canSend && (cannotSendReason || waiting) ? sendReasonId : undefined}
            whileTap={canSend ? { scale: 0.92 } : undefined}
            className="bg-primary-fill flex size-9 items-center justify-center rounded-[18px] transition-opacity aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
          >
            <Icon name="up" size={17} />
          </motion.button>
        )}
      </div>
    </form>
  );
}

/** Figma "Recording" level meter: 5 bars, 3px wide, 2px gap, up to 16px tall. */
const BAR_HEIGHTS = [6, 12, 16, 10, 5];

function LevelBars({ level }: { level: number }) {
  const reduce = useReducedMotion() || level > 0;
  return (
    <span aria-hidden className="flex h-4 items-center gap-[2px]">
      {BAR_HEIGHTS.map((h, i) => (
        <motion.span
          key={i}
          className="h-4 w-[3px] origin-center rounded-[2px] bg-danger-strong"
          style={{ scaleY: level > 0 ? Math.min(1, 0.25 + level * 3 * (h / 16)) : h / 16 }}
          animate={reduce ? undefined : { scaleY: [h / 16, Math.max(4, 16 - h + 2) / 16, h / 16] }}
          transition={{
            duration: 0.7 + i * 0.09,
            repeat: Infinity,
            ease: "easeInOut",
            delay: i * 0.06,
          }}
        />
      ))}
    </span>
  );
}
