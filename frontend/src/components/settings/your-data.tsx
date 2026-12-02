"use client";

import { Download, Trash2 } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { format } from "@/i18n/messages";
import { useLocale, useMessages } from "@/i18n/provider";
import { api, apiFetch, ApiError } from "@/lib/api";
import { downloadText } from "@/lib/download";
import { cn } from "@/lib/utils";
import { clearAccountLocalData, EXPORT_PATH, formatBytes, minutesOf, type UsageDto } from "@/lib/your-data";
import type { MeResponse } from "@/types/api";

const DEMO = process.env.NEXT_PUBLIC_LUMEN_DEMO === "1";

/** Settings → Account → "Your data": usage, download everything, delete the account (ticket 11). */
export function YourData() {
  const t = useMessages().settings.yourData;
  const locale = useLocale();
  const [usage, setUsage] = useState<UsageDto | null>(null);
  const [usageFailed, setUsageFailed] = useState(false);
  const [userId, setUserId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .get<UsageDto>("/api/users/me/usage")
      .then((u) => alive && setUsage(u))
      .catch(() => alive && setUsageFailed(true));
    api
      .get<MeResponse>("/api/auth/me")
      .then((m) => alive && setUserId(m.user.id))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const share = usage && usage.storageLimitBytes > 0 ? Math.min(1, usage.storageBytes / usage.storageLimitBytes) : 0;

  return (
    <div className="glass flex flex-col gap-5 rounded-3xl p-5">
      <h3 className="text-[15px] font-semibold text-foreground">{t.title}</h3>

      <div className="flex flex-col gap-1.5" aria-live="polite">
        {usage ? (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13.5px]">
              <span className="text-muted-foreground">{t.usageLabel}</span>
              <span className="font-medium text-foreground">
                {format(t.usage, { used: formatBytes(usage.storageBytes, locale), limit: formatBytes(usage.storageLimitBytes, locale) })}
              </span>
            </div>
            <div
              role="progressbar"
              aria-label={t.usageLabel}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(share * 100)}
              className="h-1.5 overflow-hidden rounded-full bg-foreground/10"
            >
              <div
                className={cn("h-full rounded-full", share > 0.9 ? "bg-destructive" : "bg-primary")}
                style={{ width: `${Math.max(share * 100, usage.storageBytes > 0 ? 1 : 0)}%` }}
              />
            </div>
            <span className="text-[12.5px] text-muted-foreground">
              {(
                [
                  [t.countItems.chats, usage.chats],
                  [t.countItems.documents, usage.documents],
                  [t.countItems.images, usage.images],
                  [t.countItems.pages, usage.pages],
                  [t.countItems.paths, usage.learningPaths],
                ] as const
              )
                .map(([forms, n]) => format(n === 1 ? forms.one : forms.other, { n }))
                .join(" · ")}
            </span>
          </>
        ) : usageFailed ? (
          <span className="text-[13px] text-muted-foreground">{t.usageFailed}</span>
        ) : (
          <div className="h-[46px] animate-pulse rounded-xl bg-foreground/5 motion-reduce:animate-none" aria-hidden />
        )}
      </div>

      <ExportRow />

      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-[14px] font-medium text-foreground">{t.delete}</span>
          <span className="text-[12.5px] text-muted-foreground">{t.deleteHint}</span>
        </div>
        <Button type="button" variant="destructive" className="rounded-full" onClick={() => setDeleting(true)}>
          <Trash2 /> {t.delete}
        </Button>
      </div>

      <DeleteAccountDialog open={deleting} onClose={() => setDeleting(false)} userId={userId} />
    </div>
  );
}

/** Download everything: the zip from the server (the demo builds its JSON file in the browser). */
function ExportRow() {
  const t = useMessages().settings.yourData;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  // Fetched first (not a plain link): a 429 "once an hour" or another error shows as a line here instead of the
  // browser saving the error body as a file. The zip holds no uploaded files, so it is small enough for a Blob.
  const download = async () => {
    setBusy(true);
    setNote(null);
    try {
      const res = await apiFetch(EXPORT_PATH);
      const fallback = DEMO ? "lumen-export.json" : "lumen-export.zip";
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? fallback;
      if (DEMO) downloadText(name, await res.text(), "application/json");
      else saveBlob(name, await res.blob());
    } catch (e) {
      setNote(e instanceof ApiError && e.status === 429 ? format(t.downloadWait, { minutes: minutesOf(e.details?.retryAfterSeconds) }) : t.downloadFailed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-[14px] font-medium text-foreground">{t.download}</span>
        <span className="text-[12.5px] text-muted-foreground">{DEMO ? t.downloadHintDemo : t.downloadHint}</span>
        <span role="status" className={cn("text-[12.5px] text-destructive", !note && "sr-only")}>
          {note ?? ""}
        </span>
      </div>
      <Button type="button" variant="outline" className="rounded-full" disabled={busy} onClick={() => void download()}>
        <Download /> {busy ? t.downloading : t.download}
      </Button>
    </div>
  );
}

/** Saves a fetched file on this device (object URL revoked a little after the click). */
function saveBlob(fileName: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Deleting needs the password and the typed word (DELETE), so neither a stray click nor Enter in the password field can
 * do it. Focus starts on the password field; the red button stays disabled until both are filled.
 */
function DeleteAccountDialog({ open, onClose, userId }: { open: boolean; onClose: () => void; userId: string | null }) {
  const t = useMessages().settings.yourData;
  const ids = useId();
  const [password, setPassword] = useState("");
  const [word, setWord] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field: boolean; text: string } | null>(null);
  const [wasOpen, setWasOpen] = useState(open);

  // A fresh form each time the dialog opens (derived during render, no effect).
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setPassword("");
      setWord("");
      setError(null);
      setBusy(false);
    }
  }

  const ready = password.length > 0 && word.trim().toUpperCase() === t.confirmWord && !busy;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      // `retried` = true: a wrong password must not trigger a token refresh and a second password try.
      await apiFetch("/api/users/me", { method: "DELETE", body: JSON.stringify({ password }) }, true);
      clearAccountLocalData(userId);
      // Full reload on purpose: nothing of the deleted account stays in memory.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = "/";
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiError && err.code === "INVALID_CREDENTIALS") setError({ field: true, text: t.wrongPassword });
      else if (err instanceof ApiError && err.status === 429)
        setError({ field: false, text: format(t.wait, { minutes: minutesOf(err.details?.retryAfterSeconds) }) });
      else setError({ field: false, text: t.failed });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t.dialogTitle}</DialogTitle>
            <DialogDescription>{t.dialogBody}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-pw`} className="text-[13px] font-medium text-foreground">
              {t.password}
            </label>
            <Input
              id={`${ids}-pw`}
              type="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              aria-invalid={error?.field || undefined}
              aria-describedby={error?.field ? `${ids}-err` : undefined}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-word`} className="text-[13px] font-medium text-foreground">
              {format(t.confirmLabel, { word: t.confirmWord })}
            </label>
            <Input
              id={`${ids}-word`}
              value={word}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              onChange={(e) => setWord(e.target.value)}
            />
          </div>
          {error && (
            <p id={`${ids}-err`} role="alert" className="text-[13px] text-destructive">
              {error.text}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t.cancel}
            </Button>
            <Button
              type="submit"
              disabled={!ready}
              className="bg-destructive text-white hover:bg-destructive/90 disabled:opacity-40"
            >
              {busy ? t.deleting : t.confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
