"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import type { EvalMode, EvalRunDto, PageResponse, ProviderDto, ProviderKind } from "@/types/api";

/**
 * Switching the model that answers. Picking a model anywhere (header picker, Settings → Models, Model Test ranking)
 * makes it the default provider (POST /api/providers/{id}/default): the next messages of every chat use it. The
 * session's provider list is reloaded, so the header, the composer and the thread follow at once.
 *
 * "Just switched" is remembered (module store) until the first token of that model's next answer, so the thread can
 * say "Loading <model>…" while a large model is loaded instead of looking frozen.
 */

/** Where a model runs, for labels: this computer (built-in Ollama), the browser, the person's own Ollama, a server. */
export type ModelWhere = "host" | "browser" | "ollama" | "remote";
export const whereOf = (kind: ProviderKind): ModelWhere =>
  kind === "HOST" ? "host" : kind === "BROWSER" ? "browser" : kind === "LOCAL_OLLAMA" ? "ollama" : "remote";
/** Group order in lists: this computer first. */
export const WHERE_ORDER: ModelWhere[] = ["host", "ollama", "browser", "remote"];

// ---- just switched -------------------------------------------------------------------------------------------------

let switched: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The provider id picked last, until its first answer has started (null otherwise). */
export function useJustSwitched(): string | null {
  return useSyncExternalStore(subscribe, () => switched, () => null);
}

/** Called when a token of `providerId`'s answer arrived: the model is loaded. */
export function modelAnswered(providerId: string) {
  if (switched !== providerId) return;
  switched = null;
  emit();
}

// ---- the switch ----------------------------------------------------------------------------------------------------

/**
 * Make `p` the default and reload the session's list. Resolves to true on success; on failure the list is re-read and
 * the error is thrown to the caller (which shows it in plain words).
 */
export function useSwitchModel() {
  const { reloadProviders } = useSession();
  return useCallback(
    async (p: ProviderDto) => {
      try {
        await api.post<ProviderDto>(`/api/providers/${p.id}/default`);
      } catch (e) {
        await reloadProviders();
        throw e;
      }
      switched = p.id;
      emit();
      await reloadProviders();
    },
    [reloadProviders],
  );
}

// ---- last Model Test score per model -------------------------------------------------------------------------------

export type LastScore = { score: number; mode: EvalMode; runId: string };

/**
 * The newest COMPLETED Model Test run of each provider (GET /api/evals/runs). Loaded when `active` turns true (the
 * menu opens), so an idle header makes no request; a failure just means no scores are shown.
 */
export function useLastScores(active: boolean): ReadonlyMap<string, LastScore> {
  const [scores, setScores] = useState<ReadonlyMap<string, LastScore>>(new Map());
  useEffect(() => {
    if (!active) return;
    let alive = true;
    api
      .get<PageResponse<EvalRunDto>>("/api/evals/runs?size=50")
      .then((page) => {
        if (!alive) return;
        const out = new Map<string, LastScore>();
        const done = page.items
          .filter((r) => r.status === "COMPLETED" && r.score != null)
          .sort((a, b) => (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt));
        for (const r of done) if (!out.has(r.providerId)) out.set(r.providerId, { score: r.score!, mode: r.mode, runId: r.id });
        setScores(out);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [active]);
  return scores;
}
