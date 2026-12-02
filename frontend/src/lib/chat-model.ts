"use client";

import { useSession } from "@/lib/session";
import { useStatus } from "@/lib/status";
import type { FeatureReason, ProviderDto } from "@/types/api";

/**
 * Can a turn be started right now? Every turn goes through the AI service (prepare + finalize), whatever model
 * writes the answer, so a stopped service blocks all of them.
 * - down: the AI service or the Lumen server is not running
 * - none: no provider at all (no built-in model, no browser model, no Ollama connected)
 * - hostMissing: the model in use is the built-in one, but it can't answer: not installed (./setup.sh) or Ollama
 *   not running (./start.sh), as the status says. While host chat is off the backend keeps the HOST row (status
 *   FAILED, features.chat false) but never as the default, so it is only "in use" when the user has no other model.
 */
export type ChatModel =
  | { kind: "loading" }
  | { kind: "down"; what: "ai" | "server" }
  | { kind: "none" }
  | { kind: "hostMissing"; provider: ProviderDto; reason: FeatureReason }
  | { kind: "ready"; provider: ProviderDto };

export function useChatModel(): ChatModel {
  const session = useSession();
  const status = useStatus();
  if (session.loading || !status.features) return { kind: "loading" };
  if (status.down) return { kind: "down", what: status.down };
  const provider = session.provider;
  if (!provider) return { kind: "none" };
  // The status is re-read more often than the provider list: with host chat on, a HOST row that still says chat=false
  // is stale (the app shell reloads the list) and is never "not installed".
  if (provider.kind === "HOST" && !status.features.hostChat) {
    const reason: FeatureReason = status.reasons.hostChat === "notRunning" ? "notRunning" : "notInstalled";
    return { kind: "hostMissing", provider, reason };
  }
  // The model in use was uninstalled from this computer's Ollama after it was used.
  if (provider.kind === "HOST" && provider.available === false) return { kind: "hostMissing", provider, reason: "notInstalled" };
  if (provider.kind === "HOST") return { kind: "ready", provider };
  if (!provider.features.chat) return { kind: "none" };
  return { kind: "ready", provider };
}

/**
 * Models that can answer right now (the same rules as useChatModel): the built-in row only while host chat is on,
 * other rows only with features.chat; in a Documents chat only models that cover documents.
 */
export function usableProviders(
  providers: ProviderDto[],
  hostChat: boolean,
  options: { documents?: boolean } = {},
): ProviderDto[] {
  return providers.filter(
    (p) =>
      p.available !== false && // a HOST model that was uninstalled (shown greyed out in Settings → Models)
      (p.kind === "HOST" ? hostChat : p.features.chat) &&
      (!options.documents || p.features.documents),
  );
}
