import { setupErrorText } from "@/components/app/setup-notice";
import { format } from "@/i18n/messages";
import type { AppMessages } from "@/i18n/messages/en/app";
import { ApiError } from "@/lib/api";
import { useOptionalStatus } from "@/lib/status";
import { useMessages } from "@/i18n/provider";
import { useCallback } from "react";

type Status = ReturnType<typeof useOptionalStatus>;

type Details = Record<string, unknown> | null | undefined;
type ErrorKey = keyof AppMessages["errors"];

const mb = (bytes: number) => `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;

/**
 * Plain words and a next step for an API error code (API_CONTRACT §3.2, plus the turn-stream codes), in the reader's
 * language. Never the server's own English `message`. A missing or not-running feature gets the setup text with the
 * command to run (setupErrorText).
 */
export function codeText(app: AppMessages, code: string, details?: Details, ctx: Status = null): string {
  const t = app.errors;
  const setup = setupErrorText(app.setup, code, details?.feature, details?.reason, ctx);
  if (setup) return setup;
  switch (code) {
    case "GUARD_BLOCKED":
      // The guard's refusal or support text is meant to be shown as it is (§3.2).
      return typeof details?.refusal === "string" && details.refusal ? details.refusal : t.GUARD_BLOCKED;
    case "RATE_LIMITED": {
      const s = Number(details?.retryAfterSeconds);
      return s > 0 ? format(t.rateWait, { seconds: Math.ceil(s) }) : t.RATE_LIMITED;
    }
    case "QUOTA_EXCEEDED":
      if (details?.quota === "pages") return t.quotaPages;
      if (details?.quota === "storage" || details?.quota === "pageStorage") return t.quotaStorage;
      return t.QUOTA_EXCEEDED;
    case "PAYLOAD_TOO_LARGE": {
      const max = Number(details?.maxBytes);
      return max > 0 ? format(t.payloadMax, { size: mb(max) }) : t.PAYLOAD_TOO_LARGE;
    }
    case "UNSUPPORTED_MEDIA_TYPE": {
      const allowed = Array.isArray(details?.allowed) ? (details.allowed as unknown[]).filter((x) => typeof x === "string") : [];
      return allowed.length ? format(t.mediaAllowed, { types: allowed.join(", ") }) : t.UNSUPPORTED_MEDIA_TYPE;
    }
    case "INTERNAL_ERROR":
      return typeof details?.correlationId === "string" ? format(t.internalRef, { id: details.correlationId }) : t.INTERNAL_ERROR;
    case "NETWORK_ERROR":
      return t.NETWORK;
    default:
      return code in t ? t[code as ErrorKey] : t.GENERIC;
  }
}

/** errorText bound to the reader's language and the feature status, for components. */
export function useErrorText(): (e: unknown) => string {
  const app = useMessages().app;
  const status = useOptionalStatus();
  return useCallback((e: unknown) => errorText(app, e, status), [app, status]);
}

/** codeText for anything thrown: an ApiError by its code, a failed fetch as "can't be reached". */
export function errorText(app: AppMessages, e: unknown, ctx: Status = null): string {
  if (e instanceof ApiError) return codeText(app, e.code, e.details, ctx);
  if (e instanceof TypeError) return app.errors.NETWORK; // fetch() rejects with a TypeError when offline
  return app.errors.GENERIC;
}
