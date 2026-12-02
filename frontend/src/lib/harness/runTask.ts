import { api, ApiError, refusalOf, retryableRefusal } from "@/lib/api";
import { providerRegistry } from "@/lib/providers/registry";
import { describeProviderError, type ClientModelProvider, type GenerateDone } from "@/lib/providers/types";
import { postSse } from "@/lib/sse";
import type {
  BlockedEvent,
  ChatMessage,
  CompleteTurnRequest,
  ErrorEvent,
  FinishReason,
  HarnessTurnRequest,
  PreparedEvent,
  ProviderDto,
  TurnResult,
} from "@/types/api";
import { createClientGuard, stripReasoning } from "./clientGuard";

/**
 * One non-MESSAGE harness turn outside React (Model Test cases, learning, quizzes, image prompts).
 * Same protocol as useHarnessTurn: SERVER providers stream until `done`; CLIENT providers end with `prepared`,
 * generate in this browser, then POST /complete (422 SCHEMA_INVALID → generate again with the repair messages).
 */
export type TaskOutcome =
  | { ok: true; result: TurnResult }
  | {
      ok: false;
      code: string;
      message: string;
      retryable: boolean;
      feature?: string;
      reason?: string;
      /** The turn, when one was started (STREAM_INTERRUPTED: ask GET /api/harness/turns/{turnId}). */
      turnId?: string | null;
      /** HTTP status of an error before the stream started (409, 429, …) and its details (currentState, retryAfterSeconds). */
      status?: number;
      details?: Record<string, unknown> | null;
    };

export type TaskProgress = { stage?: string; detail?: string; modelProgress?: number };

export type TaskOptions = {
  signal?: AbortSignal;
  onProgress?: (p: TaskProgress) => void;
  /** The visible text so far (SERVER `token` events, or the browser model's output without reasoning). */
  onDraft?: (visibleTextSoFar: string) => void;
  /** A new attempt starts: the draft so far is void. */
  onRetry?: () => void;
  /** The turn id, as soon as it is known (for Stop). */
  onTurn?: (turnId: string) => void;
};

export async function runTask(
  req: HarnessTurnRequest,
  provider: ProviderDto,
  opts: TaskOptions = {},
): Promise<TaskOutcome> {
  const { signal, onProgress, onDraft, onRetry, onTurn } = opts;
  let client: ClientModelProvider | null = null;
  try {
    if (provider.generation === "CLIENT") {
      client = await providerRegistry.get(provider);
      if (!client.isReady()) await client.ensureReady((p) => onProgress?.({ stage: "LOADING_MODEL", modelProgress: p }));
    }
  } catch (e) {
    return { ok: false, code: "PROVIDER_ERROR", message: describeProviderError(e).kind, retryable: true };
  }

  let turnId: string | null = null;
  let draft = "";
  try {
    const events = await postSse("/api/harness/turns", req, signal);
    for await (const { event, data } of events) {
      switch (event) {
        case "turn":
          turnId = (data as { turnId: string }).turnId;
          onTurn?.(turnId);
          break;
        case "status":
          onProgress?.({ stage: (data as { stage: string }).stage, detail: (data as { detail?: string }).detail });
          break;
        case "token":
          draft += (data as { text: string }).text;
          onDraft?.(stripReasoning(draft));
          break;
        case "retry":
          draft = "";
          onRetry?.();
          break;
        case "done":
          return { ok: true, result: data as TurnResult };
        case "blocked":
          return { ok: false, code: "GUARD_BLOCKED", message: (data as BlockedEvent).refusal, retryable: false };
        case "cancelled":
          return { ok: false, code: "CANCELLED", message: "", retryable: true };
        case "error": {
          const e = data as ErrorEvent;
          return { ok: false, code: e.code, message: e.message, retryable: e.retryable, turnId, details: e.details ?? null, ...refusalOf(e.details) };
        }
        case "prepared": {
          const prep = data as PreparedEvent;
          turnId = prep.turnId;
          onTurn?.(turnId);
          if (!client) return { ok: false, code: "PROVIDER_ERROR", message: "", retryable: true, turnId };
          return await clientTurn(client, prep, req.task, signal, onProgress, onDraft, onRetry);
        }
      }
    }
    return { ok: false, code: "STREAM_INTERRUPTED", message: "", retryable: true, turnId };
  } catch (e) {
    if (turnId) await api.post(`/api/harness/turns/${turnId}/cancel`, { reason: "USER" }).catch(() => undefined);
    if (e instanceof ApiError) {
      const refusal = refusalOf(e.details);
      return {
        ok: false,
        code: e.code,
        message: e.message,
        retryable: e.status >= 500 && retryableRefusal(e.code, refusal.reason),
        turnId,
        status: e.status,
        details: (e.details as Record<string, unknown> | null | undefined) ?? null,
        ...refusal,
      };
    }
    if (e instanceof DOMException && e.name === "AbortError") return { ok: false, code: "CANCELLED", message: "", retryable: true, turnId };
    return { ok: false, code: "STREAM_INTERRUPTED", message: "", retryable: true, turnId };
  }
}

async function clientTurn(
  client: ClientModelProvider,
  prep: PreparedEvent,
  task: HarnessTurnRequest["task"],
  signal: AbortSignal | undefined,
  onProgress: ((p: TaskProgress) => void) | undefined,
  onDraft?: (visibleTextSoFar: string) => void,
  onRetry?: () => void,
): Promise<TaskOutcome> {
  let extra: ChatMessage[] = [];
  let attempt = prep.attempt;
  let first = true;
  for (;;) {
    if (!first) onRetry?.();
    first = false;
    onProgress?.({ stage: "GENERATING" });
    const gen = new AbortController();
    const onAbort = () => gen.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const guard = createClientGuard(prep.clientGuard);
    const started = performance.now();
    let raw = "";
    let guardReason: FinishReason | null = null;
    let done: GenerateDone | null = null;
    try {
      const it = client.generate({
        messages: [...prep.messages, ...extra],
        params: prep.params,
        schema: prep.outputSchema,
        profile: prep.modelProfile,
        signal: gen.signal,
      });
      for (;;) {
        const r = await it.next();
        if (r.done) {
          done = r.value;
          break;
        }
        raw += r.value.text;
        const visible = stripReasoning(raw);
        onDraft?.(visible);
        const g = guard.check(visible);
        if (g) {
          guardReason = g.reason;
          gen.abort();
          await it.return?.(undefined as never).catch(() => undefined);
          break;
        }
      }
    } catch (e) {
      if (!gen.signal.aborted) {
        await api
          .post(`/api/harness/turns/${prep.turnId}/cancel`, { reason: "CLIENT_ERROR", errorCode: "PROVIDER_ERROR" })
          .catch(() => undefined);
        return { ok: false, code: "PROVIDER_ERROR", message: describeProviderError(e).kind, retryable: true, turnId: prep.turnId };
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
    if (signal?.aborted) {
      await api.post(`/api/harness/turns/${prep.turnId}/cancel`, { reason: "USER" }).catch(() => undefined);
      return { ok: false, code: "CANCELLED", message: "", retryable: true, turnId: prep.turnId };
    }
    const finishReason: FinishReason = guardReason ?? done?.finishReason ?? "STOP";
    const stats: CompleteTurnRequest["stats"] = done?.stats ?? {
      model: client.model, ttftMs: null, tokensPerSec: null, outputTokens: null, promptTokens: null,
      totalMs: Math.round(performance.now() - started),
    };
    onProgress?.({ stage: "CHECKING_OUTPUT" });
    try {
      const body: CompleteTurnRequest = { content: raw, finishReason, stats, attempt };
      return { ok: true, result: await api.post<TurnResult>(`/api/harness/turns/${prep.turnId}/complete`, body) };
    } catch (e) {
      if (e instanceof ApiError && e.status === 422 && e.code === "SCHEMA_INVALID" && task !== "EVAL_CASE") {
        const d = (e.details ?? {}) as { attemptsLeft?: number; repairMessages?: ChatMessage[] };
        if ((d.attemptsLeft ?? 0) > 0) {
          extra = [...extra, ...(d.repairMessages ?? [])];
          attempt += 1;
          continue;
        }
      }
      if (e instanceof ApiError) return { ok: false, code: e.code, message: e.message, retryable: true, turnId: prep.turnId, status: e.status };
      return { ok: false, code: "STREAM_INTERRUPTED", message: "", retryable: true, turnId: prep.turnId };
    }
  }
}
