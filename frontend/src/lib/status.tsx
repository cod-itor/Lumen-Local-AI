"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import type { FeatureReason, SystemStatusDto } from "@/types/api";

/** GET /api/system/status (API_CONTRACT §4.11): which host features exist. null = not loaded yet. */
type Features = SystemStatusDto["ai"]["features"];
export type FeatureKey = Exclude<keyof Features, "tts" | "guardClassifier">;
/**
 * `down` = what is not running when no feature can be trusted: the AI service, or the Lumen server itself.
 * `reasons` = why each false flag is false (`featureReasons`; missing = notInstalled).
 */
type StatusSnapshot = {
  features: Features | null;
  reasons: Partial<Record<string, FeatureReason>>;
  down: "ai" | "server" | null;
};
/** `refresh` checks again and resolves with the new status (so "Try again" can say when nothing changed). */
type StatusCtx = StatusSnapshot & { refresh: () => Promise<StatusSnapshot> };

/**
 * ready · missing (skipped in ./setup.sh: run ./setup.sh) · notRunning (installed, but Ollama or the search service
 * is not answering: run ./start.sh) · down (a Lumen service is stopped) · loading (not known yet).
 */
export type FeatureState = "loading" | "ready" | "missing" | "notRunning" | "down";

const OFF: Features = {
  hostChat: false, documents: false, images: false, bgRemoval: false, voice: false, voiceKhmer: false, tts: false,
  translation: false, webSearch: false, guardClassifier: false,
};

/** The item to tick in ./setup.sh for each feature (the script's own English labels, the same in every language). */
export const SETUP_LABELS: Record<FeatureKey, string> = {
  hostChat: "Chat with the built-in model",
  documents: "Documents",
  webSearch: "Web search",
  translation: "Khmer translation",
  voice: "Voice input, English",
  voiceKhmer: "Voice input, Khmer",
  bgRemoval: "Background removal",
  images: "Image generation",
};

const Ctx = createContext<StatusCtx | null>(null);

export function StatusProvider({ children }: { children: ReactNode }) {
  const [features, setFeatures] = useState<Features | null>(null);
  const [reasons, setReasons] = useState<StatusCtx["reasons"]>({});
  const [down, setDown] = useState<StatusCtx["down"]>(null);
  const [tick, setTick] = useState(0);
  const waiting = useRef<((s: StatusSnapshot) => void)[]>([]);
  useEffect(() => {
    let alive = true;
    const settle = (snap: StatusSnapshot) => {
      if (!alive) return; // a newer check is running and settles the waiting callers
      setFeatures(snap.features);
      setReasons(snap.reasons);
      setDown(snap.down);
      const resolve = waiting.current;
      waiting.current = [];
      resolve.forEach((r) => r(snap));
    };
    api
      .get<SystemStatusDto>("/api/system/status")
      // A key an older server does not send counts as false.
      .then((s) =>
        settle({ features: { ...OFF, ...s.ai.features }, reasons: s.ai.featureReasons ?? {}, down: s.ai.reachable ? null : "ai" }),
      )
      .catch(() => settle({ features: OFF, reasons: {}, down: "server" }));
    return () => {
      alive = false;
    };
  }, [tick]);
  const refresh = useCallback(
    () =>
      new Promise<StatusSnapshot>((resolve) => {
        waiting.current.push(resolve);
        setTick((n) => n + 1);
      }),
    [],
  );
  const value = useMemo(() => ({ features, reasons, down, refresh }), [features, reasons, down, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStatus() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useStatus must be used inside <StatusProvider>");
  return ctx;
}

/** Same as useStatus, but null outside the app shell (e.g. the landing page's static composer). */
export function useOptionalStatus() {
  return useContext(Ctx);
}

export function featureState(ctx: StatusSnapshot | null, key: FeatureKey): FeatureState {
  if (!ctx) return "ready"; // static composer outside the app: nothing is gated
  if (!ctx.features) return "loading";
  if (ctx.down) return "down";
  if (ctx.features[key]) return "ready";
  return ctx.reasons[key] === "notRunning" ? "notRunning" : "missing";
}

/**
 * Which program is not answering for a notRunning feature (only hostChat, documents and webSearch can be notRunning):
 * Ollama, except for web search, where it is Ollama only when documents is notRunning too, else the search service.
 */
export function stoppedProgram(ctx: StatusSnapshot | null, key: string): "ollama" | "search" {
  if (key !== "webSearch") return "ollama";
  return ctx?.reasons.documents === "notRunning" ? "ollama" : "search";
}

export function useFeature(key: FeatureKey): FeatureState {
  return featureState(useOptionalStatus(), key);
}
