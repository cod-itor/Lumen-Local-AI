"use client";

import { motion } from "motion/react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Composer } from "@/components/app/composer";
import { useAttachToDocuments } from "./attach-to-documents";
import { featureTextOf, ModelNotice, modelNoticeText, setupErrorOf } from "@/components/app/setup-notice";
import { useLocale, useMessages } from "@/i18n/provider";
import { api, ApiError } from "@/lib/api";
import { useChatModel } from "@/lib/chat-model";
import { setPendingPrompt } from "@/lib/harness/pending";
import { useSession } from "@/lib/session";
import { featureState, useStatus } from "@/lib/status";
import { cn } from "@/lib/utils";
import type { Suggestion } from "@/types";
import type { ChatDto } from "@/types/api";

/** Figma "01 · Chat · New": centered title, composer, suggestion chips. */
export function NewChat({ suggestions }: { suggestions: Suggestion[] }) {
  const router = useRouter();
  const msgs = useMessages();
  const m = msgs.app.chat;
  const locale = useLocale();
  const session = useSession();
  const status = useStatus();
  const model = useChatModel();
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [restore, setRestore] = useState<{ text: string; key: number } | null>(null);
  const reasonId = useId();
  const attach = useAttachToDocuments();
  const providerWeb = session.provider?.features.webSearch ?? true;
  /** Chat turns always ask for web search once it is ready; the Rules panel switch `quality.web_search` decides on the server. */
  const webForSuggestion = providerWeb && featureState(status, "webSearch") === "ready";
  /** Why a suggestion can't be used here (its feature skipped in ./setup.sh, or not running), or null. */
  const unavailable = (s: Suggestion) => (s.needs ? featureTextOf(msgs.app.setup, status, s.needs) : null);

  // New chat = POST /api/chats, then the chat page sends the first message (FRONTEND.md §7.2).
  const open = async (text: string, webSearch = false) => {
    if (creating || model.kind !== "ready") return; // the notice below says why and what to do
    setCreating(true);
    setError(null);
    try {
      const chat = await api.post<ChatDto>("/api/chats", { tab: "CHAT" });
      session.touchChat(chat);
      setPendingPrompt(chat.id, text, webSearch);
      router.push(`/chat/${chat.id}`);
    } catch (e) {
      // Nothing was saved: give the text back and say why in our own words.
      if (e instanceof ApiError && e.code === "FEATURE_UNAVAILABLE") void status.refresh();
      setError(setupErrorOf(msgs.app.setup, e, status) ?? m.live.startFailed);
      setRestore({ text, key: Date.now() });
      setCreating(false);
    }
  };

  return (
    <div className="flex h-full flex-col items-center pt-[238px] max-[860px]:pt-[18vh]">
      <h1 className="px-4 text-center text-[30px] font-semibold tracking-[-0.9px] text-balance text-foreground">
        {m.heading}
      </h1>
      <div className="mt-[22px] w-full max-w-[calc(var(--chat-width)+20px)]">
        {attach.panel}
        <Composer
          onFiles={attach.onFiles}
          onValueChange={attach.onText}
          busy={creating}
          canSend={model.kind === "ready"}
          waiting={model.kind === "loading"}
          cannotSendReason={modelNoticeText(msgs.app.setup, model)}
          restore={restore}
          onSubmit={(text, o) => void open(text, o.webSearch && providerWeb)}
          draftKey="new"
        />
        {/* A permanent live region: a suggestion's reason (or a failed create) is read out when it appears. */}
        <p role="status" className={cn("text-center text-[13px] text-muted-foreground", error && "mt-3")}>
          {error}
        </p>
        <ModelNotice model={model} className="mt-4" />
      </div>
      <motion.ul
        initial="hidden"
        animate="show"
        variants={{ show: { transition: { staggerChildren: 0.04, delayChildren: 0.1 } } }}
        className="mt-4 flex flex-wrap justify-center gap-2"
      >
        {suggestions.map((s) => {
          const reason = unavailable(s);
          return (
            <motion.li
              key={s.id}
              variants={{ hidden: { opacity: 0, y: 6 }, show: { opacity: 1, y: 0 } }}
            >
              {reason && (
                <span id={`${reasonId}-${s.id}`} className="sr-only">
                  {reason}
                </span>
              )}
              <button
                type="button"
                aria-disabled={reason ? true : undefined}
                aria-describedby={reason ? `${reasonId}-${s.id}` : undefined}
                title={reason ?? undefined}
                onClick={() => (reason ? setError(reason) : void open(s.label[locale], webForSuggestion))}
                className={cn(
                  "rounded-full border border-border px-[14px] py-2 text-[13px] font-medium whitespace-nowrap text-foreground transition-colors hover:bg-accent",
                  reason && "opacity-50",
                )}
              >
                {s.label[locale]}
              </button>
            </motion.li>
          );
        })}
      </motion.ul>
    </div>
  );
}
