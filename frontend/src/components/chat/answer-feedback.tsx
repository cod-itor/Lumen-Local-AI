"use client";

import { Languages } from "lucide-react";
import { useState } from "react";
import { Icon } from "@/components/icon";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { useMessages } from "@/i18n/provider";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { MessageDto } from "@/types/api";

const btn =
  "flex size-[30px] items-center justify-center rounded-[15px] text-icon transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40 aria-pressed:text-foreground aria-pressed:bg-accent";

/** Fixed English keys sent as `reason`, so later lists can group them; the labels are translated. */
export const FEEDBACK_REASONS = ["wrong", "did_not_answer", "too_long", "bad_khmer"] as const;
type Reason = (typeof FEEDBACK_REASONS)[number];
type Feedback = { rating: 1 | -1; reason: string | null } | null;

/**
 * Thumbs up / down (POST /api/messages/{id}/feedback). The screen changes at once and goes back on an error. Thumbs
 * down is saved straight away; a small popover then offers an optional reason, which overwrites it with the reason.
 */
export function FeedbackButtons({ message }: { message: MessageDto }) {
  const a = useMessages().app.chat.actions;
  const [fb, setFb] = useState<Feedback>(message.meta.feedback);
  const [reasonOpen, setReasonOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const send = async (next: NonNullable<Feedback>) => {
    const before = fb;
    setFb(next);
    setNote(null);
    try {
      await api.post(`/api/messages/${message.id}/feedback`, next.reason ? next : { rating: next.rating });
      return true;
    } catch {
      setFb(before);
      setNote(a.feedbackFailed);
      return false;
    }
  };

  const pickReason = async (reason: Reason) => {
    if (await send({ rating: -1, reason })) {
      setReasonOpen(false);
      setNote(a.feedbackThanks);
      window.setTimeout(() => setNote((n) => (n === a.feedbackThanks ? null : n)), 2000);
    }
  };

  return (
    <>
      <button
        type="button"
        aria-label={a.goodResponse}
        title={a.goodResponse}
        aria-pressed={fb?.rating === 1}
        className={btn}
        onClick={() => void send({ rating: 1, reason: null })}
      >
        <Icon name="chat-tup" size={15} />
      </button>
      <Popover open={reasonOpen} onOpenChange={setReasonOpen}>
        <PopoverTrigger
          aria-label={a.badResponse}
          title={a.badResponse}
          aria-pressed={fb?.rating === -1}
          className={btn}
          onClick={() => {
            if (fb?.rating !== -1) void send({ rating: -1, reason: null });
          }}
        >
          <Icon name="chat-tdown" size={15} />
        </PopoverTrigger>
        <PopoverContent side="top" align="start" sideOffset={8} className="w-[min(280px,calc(100vw-24px))] gap-2 rounded-2xl p-3">
          <PopoverTitle className="text-[12.5px] font-semibold text-muted-foreground">{a.feedbackTitle}</PopoverTitle>
          <div className="flex flex-wrap gap-1.5">
            {FEEDBACK_REASONS.map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={fb?.reason === r}
                onClick={() => void pickReason(r)}
                className={cn(
                  "rounded-full border border-border px-3 py-[5px] text-[12.5px] font-medium text-foreground transition-colors hover:bg-accent",
                  "aria-pressed:border-foreground/40 aria-pressed:bg-accent",
                )}
              >
                {a.feedbackReasons[r]}
              </button>
            ))}
          </div>
        </PopoverContent>
      </Popover>
      <span role="status" className={cn("text-[11.5px] text-muted-foreground", !note && "sr-only")}>
        {note ?? ""}
      </span>
    </>
  );
}

/** Which language "Translate" offers for this answer, or null (shown in both, or no translation model). */
export function translateTarget(message: MessageDto, translationReady: boolean): "EN" | "KM" | null {
  if (!translationReady) return null;
  const lang = message.meta.outputLanguage;
  if (lang === "EN") return "KM";
  // A Khmer answer translated by the app already has its English original (Show original).
  if (lang === "KM" && !message.originalContent) return "EN";
  return null;
}

export type TranslateError = "failed" | "unavailable" | "busy";

/** POST /api/messages/{id}/translate → the text, or why not. */
export async function translateAnswer(id: string, target: "EN" | "KM"): Promise<{ text: string } | { error: TranslateError }> {
  try {
    const r = await api.post<{ messageId: string; target: "EN" | "KM"; text: string }>(`/api/messages/${id}/translate`, { target });
    return { text: r.text };
  } catch (e) {
    if (e instanceof ApiError && e.code === "FEATURE_UNAVAILABLE") return { error: "unavailable" };
    if (e instanceof ApiError && e.status === 429) return { error: "busy" };
    return { error: "failed" };
  }
}

export function TranslateButton({
  target,
  active,
  loading,
  onClick,
}: {
  target: "EN" | "KM";
  active: boolean;
  loading: boolean;
  onClick: () => void;
}) {
  const a = useMessages().app.chat.actions;
  const label = active ? a.hideTranslation : loading ? a.translating : target === "KM" ? a.translate : a.translateToEnglish;
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={active} disabled={loading} className={btn} onClick={onClick}>
      <Languages size={15} aria-hidden className={cn(loading && "animate-pulse")} />
    </button>
  );
}
