"use client";

import { useState } from "react";
import { CopyCommand } from "@/components/settings/copy-command";
import { buttonVariants } from "@/components/ui/button";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { ApiError } from "@/lib/api";
import type { ChatModel } from "@/lib/chat-model";
import { featureState, SETUP_LABELS, stoppedProgram, useOptionalStatus, type FeatureKey } from "@/lib/status";
import { openSettings } from "@/lib/settings-modal";
import { cn } from "@/lib/utils";

type SetupMessages = ReturnType<typeof useMessages>["app"]["setup"];
type Status = ReturnType<typeof useOptionalStatus>;

/**
 * "Cannot be used right now because Ollama / the search service is not running, run ./start.sh" for a feature that
 * is installed but whose program does not answer (Amendment 1: only hostChat, documents and webSearch).
 */
function notRunningText(s: SetupMessages, feature: string, ctx: Status): string {
  if (feature === "hostChat") return s.notRunning.hostChat;
  if (feature === "documents") return s.notRunning.documents;
  if (feature === "webSearch") {
    return stoppedProgram(ctx, "webSearch") === "ollama" ? s.notRunning.webSearchOllama : s.notRunning.webSearch;
  }
  return s.notRunning.other;
}

/**
 * What to show for a feature that can't be used: skipped in ./setup.sh ("not installed, run ./setup.sh and tick
 * it"), installed but its program not answering ("run ./start.sh"), or a stopped Lumen service ("run ./start.sh").
 * Never a fake "Ready", never a dead end.
 */
export function useFeatureText(key: FeatureKey): string | null {
  return featureTextOf(useMessages().app.setup, useOptionalStatus(), key);
}

/** useFeatureText without the hooks, for a list of features. */
export function featureTextOf(s: SetupMessages, ctx: Status, key: FeatureKey): string | null {
  const state = featureState(ctx, key);
  if (state === "missing") return format(s.missing[key], { tick: SETUP_LABELS[key] });
  if (state === "notRunning") return notRunningText(s, key, ctx);
  if (state === "down") return s.down[ctx?.down ?? "ai"];
  return null;
}

/**
 * Our EN/KM text for a refusal the backend sends when a feature is off: 503 FEATURE_UNAVAILABLE with
 * `details: { feature, reason? }` (reason notRunning → ./start.sh, else ./setup.sh), or 503 AI_SERVICE_UNAVAILABLE.
 * Chosen by code + details only, never by the English message. null for any other error.
 */
export function setupErrorText(
  s: SetupMessages,
  code: string,
  feature?: unknown,
  reason?: unknown,
  ctx: Status = null,
): string | null {
  if (code === "AI_SERVICE_UNAVAILABLE") return s.down.ai;
  if (code !== "FEATURE_UNAVAILABLE" || typeof feature !== "string") return null;
  if (reason === "notRunning") return notRunningText(s, feature, ctx);
  if (!(feature in SETUP_LABELS)) return null;
  const key = feature as FeatureKey;
  return format(s.missing[key], { tick: SETUP_LABELS[key] });
}

/** setupErrorText for a thrown error (ApiError from lib/api). */
export function setupErrorOf(s: SetupMessages, e: unknown, ctx: Status = null): string | null {
  return e instanceof ApiError ? setupErrorText(s, e.code, e.details?.feature, e.details?.reason, ctx) : null;
}

/** A card with the reason and the command to run; nothing when the feature works (or is still loading). */
export function FeatureNotice({ feature, className }: { feature: FeatureKey; className?: string }) {
  const ctx = useOptionalStatus();
  const state = featureState(ctx, feature);
  const text = useFeatureText(feature);
  if (!text) return null;
  if (state === "notRunning") {
    const retry = ctx && (async () => featureState(await ctx.refresh(), feature) === "notRunning");
    return <SetupCard text={text} command="./start.sh" retry={retry ?? undefined} className={className} />;
  }
  return <SetupCard text={text} command={state === "down" ? "./start.sh" : "./setup.sh"} reload={state === "down"} className={className} />;
}

/** The text of ModelNotice (also read out with the composer's disabled Send button); null when a model can answer. */
export function modelNoticeText(s: SetupMessages, model: ChatModel): string | null {
  if (model.kind === "loading" || model.kind === "ready") return null;
  if (model.kind === "down") return s.down[model.what];
  if (model.kind === "hostMissing" && model.reason === "notRunning") return s.notRunning.hostChat;
  return format(model.kind === "none" ? s.noModel.none : s.noModel.hostNotInstalled, { tick: SETUP_LABELS.hostChat });
}

/** "No model yet": the two ways to get one (Settings → Models, or the built-in model via ./setup.sh). */
export function ModelNotice({ model, className }: { model: ChatModel; className?: string }) {
  const s = useMessages().app.setup;
  const ctx = useOptionalStatus();
  const text = modelNoticeText(s, model);
  if (!text) return null;
  if (model.kind === "down") return <SetupCard text={text} command="./start.sh" reload className={className} />;
  const settings = (
    <button
      type="button"
      onClick={(e) => openSettings("manage-models", e.currentTarget)}
      className={cn(buttonVariants({ size: "sm" }), "rounded-full")}
    >
      {s.noModel.open}
    </button>
  );
  if (model.kind === "hostMissing" && model.reason === "notRunning") {
    const retry = ctx && (async () => featureState(await ctx.refresh(), "hostChat") === "notRunning");
    return (
      <SetupCard text={text} command="./start.sh" retry={retry ?? undefined} className={className}>
        {settings}
      </SetupCard>
    );
  }
  return (
    <SetupCard text={text} command="./setup.sh" className={className}>
      {settings}
    </SetupCard>
  );
}

function SetupCard({
  text,
  command,
  reload = false,
  retry,
  className,
  children,
}: {
  text: string;
  command: string;
  /** A Lumen service was down: reload the page after ./start.sh. */
  reload?: boolean;
  /**
   * A program was not running: check the status again after ./start.sh (keeps what the person typed). Resolves
   * true when it is still not running, which is then said in the card so the click is never silent.
   */
  retry?: () => Promise<boolean>;
  className?: string;
  children?: React.ReactNode;
}) {
  const s = useMessages().app.setup;
  const [checking, setChecking] = useState(false);
  const [still, setStill] = useState(false);
  const tryAgain = async () => {
    if (!retry || checking) return;
    setChecking(true);
    setStill(false);
    try {
      setStill(await retry());
    } finally {
      setChecking(false);
    }
  };
  return (
    <div role="status" className={cn("glass flex w-full flex-col items-start gap-3 rounded-[20px] p-4 text-left", className)}>
      <p className="text-[13.5px] leading-[20px] text-muted-foreground">{text}</p>
      <div className="w-full max-w-[320px]">
        <CopyCommand value={command} />
      </div>
      {(children || reload || retry) && (
        <div className="flex flex-wrap items-center gap-2">
          {children}
          {retry && (
            <button
              type="button"
              onClick={() => void tryAgain()}
              aria-busy={checking || undefined}
              className={cn(buttonVariants({ variant: "outline", size: "sm" }), "rounded-full", checking && "opacity-60")}
            >
              {s.tryAgain}
            </button>
          )}
          {reload && (
            <button
              type="button"
              onClick={() => window.location.reload()}
              className={cn(buttonVariants({ variant: "outline", size: "sm" }), "rounded-full")}
            >
              {s.reload}
            </button>
          )}
        </div>
      )}
      {retry && still && <p className="text-[12.5px] leading-[18px] text-muted-foreground">{s.stillNotRunning}</p>}
    </div>
  );
}
