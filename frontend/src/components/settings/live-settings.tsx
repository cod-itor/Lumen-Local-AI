"use client";

import Link from "next/link";
import { ArrowRight, Check, Gauge, Laptop, LogOut, Plus } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { useFeatureText } from "@/components/app/setup-notice";
import { buttonVariants } from "@/components/ui/button";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { api } from "@/lib/api";
import { initialsOf, useSession } from "@/lib/session";
import { useErrorText } from "@/lib/error-text";
import { useLastScores, useSwitchModel, whereOf, WHERE_ORDER } from "@/lib/model-switch";
import { nameOf } from "@/components/app/model-picker";
import { usableProviders } from "@/lib/chat-model";
import { featureState, SETUP_LABELS, stoppedProgram, useStatus, type FeatureKey } from "@/lib/status";
import { showSettingsSection } from "@/lib/settings-modal";
import { cn } from "@/lib/utils";
import type { MeResponse, OutputLanguage, ProviderDto, SettingsDto } from "@/types/api";
import { clearAllDrafts } from "@/lib/drafts";

/** The signed-in user (GET /api/auth/me) and a real log out (POST /api/auth/logout). */
export function AccountCard() {
  const s = useMessages().settings.account;
  const [me, setMe] = useState<MeResponse | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .get<MeResponse>("/api/auth/me")
      .then((m) => alive && setMe(m))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const logOut = async () => {
    clearAllDrafts();
    await api.post("/api/auth/logout").catch(() => undefined);
    // Full reload on purpose: nothing of the old session stays in memory.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/login";
  };

  return (
    <div className="glass flex flex-wrap items-center gap-4 rounded-3xl p-5">
      <span className="bg-brand-gradient flex size-11 items-center justify-center rounded-full text-[14px] font-semibold text-white">
        {me ? initialsOf(me.user.name) : "…"}
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[15px] font-semibold text-foreground">{me ? me.user.name : s.loading}</span>
        {me && <span className="truncate text-[13.5px] text-muted-foreground">{me.user.email}</span>}
      </div>
      <button type="button" onClick={() => void logOut()} className={cn(buttonVariants({ variant: "outline" }), "rounded-full")}>
        <LogOut /> {s.logOut}
      </button>
    </div>
  );
}

/**
 * The user's models grouped by where they run, with "Make default" and "Test", the last Model Test score, and how to
 * get another model; plus which helper models are installed on this computer. The list is the session's, so the
 * header picker follows a switch made here (lib/model-switch).
 */
export function YourModels() {
  const msgs = useMessages();
  const s = msgs.settings.yourModels;
  const status = useStatus();
  const session = useSession();
  const switchModel = useSwitchModel();
  const plainError = useErrorText();
  const scores = useLastScores(true);
  const [failed, setFailed] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const providers: ProviderDto[] | null = session.loading ? null : session.providers;
  const { reloadProviders } = session;

  const load = useCallback(async () => {
    setFailed(false);
    void status.refresh();
    try {
      await reloadProviders();
    } catch {
      setFailed(true);
    }
  }, [status, reloadProviders]);

  // Fresh list on open: models pulled into Ollama since the app started show up here.
  useEffect(() => {
    void reloadProviders();
  }, [reloadProviders]);

  const use = async (p: ProviderDto) => {
    setSwitching(p.id);
    setNote(null);
    try {
      await switchModel(p);
      setNote({ ok: true, text: format(s.switched, { model: nameOf(p) }) });
    } catch (e) {
      setNote({ ok: false, text: `${s.switchFailed} ${plainError(e)}` });
    } finally {
      setSwitching(null);
    }
  };

  // An uninstalled HOST model (available false) can be removed; an installed one cannot (409 CANNOT_DELETE_HOST).
  const remove = async (p: ProviderDto) => {
    setSwitching(p.id);
    setNote(null);
    try {
      await api.del(`/api/providers/${p.id}`);
      await reloadProviders();
      setNote({ ok: true, text: format(s.removed, { model: nameOf(p) }) });
    } catch (e) {
      setNote({ ok: false, text: `${s.removeFailed} ${plainError(e)}` });
    } finally {
      setSwitching(null);
    }
  };

  const inUse = session.provider;
  const usable = providers ? usableProviders(providers, status.features?.hostChat ?? false) : [];
  const groups = WHERE_ORDER.map((where) => ({ where, list: (providers ?? []).filter((p) => whereOf(p.kind) === where) })).filter(
    (g) => g.list.length > 0,
  );
  const f = status.features;
  const HELPERS = ["documents", "webSearch", "translation", "voice", "voiceKhmer", "bgRemoval", "images"] as const satisfies FeatureKey[];
  // A stopped AI service is not "not installed": say what is down instead of listing everything as missing.
  const downText = status.down ? msgs.app.setup.down[status.down] : null;
  // The built-in model can't answer: not installed (./setup.sh), or installed while Ollama is not running (./start.sh).
  const host = featureState(status, "hostChat");
  const hostMissing = host === "missing" || host === "notRunning";
  const startHint = (key: FeatureKey) => (stoppedProgram(status, key) === "ollama" ? s.startHintOllama : s.startHintSearch);
  const notRunningIn = (snap: Parameters<typeof featureState>[0]) =>
    featureState(snap, "hostChat") === "notRunning" || HELPERS.some((key) => featureState(snap, key) === "notRunning");
  const anyNotRunning = notRunningIn(status);
  const [checking, setChecking] = useState(false);
  const [still, setStill] = useState(false);
  // "Try again" re-reads the status; when nothing changed it says so, so the click is never silent.
  const tryAgain = async () => {
    if (checking) return;
    setChecking(true);
    setStill(false);
    try {
      setStill(notRunningIn(await status.refresh()));
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="glass overflow-hidden rounded-3xl">
        {failed ? (
          <div className="flex items-center gap-3 p-5 text-[14px] text-muted-foreground">
            {s.loadFailed}
            <button type="button" onClick={() => void load()} className="font-medium text-foreground underline">
              {s.retry}
            </button>
          </div>
        ) : providers === null ? (
          <div className="h-[76px] animate-pulse bg-foreground/5" />
        ) : (
          <>
            {groups.map((g) => (
              <section key={g.where} aria-label={s.groups[g.where]} className="border-b border-border last:border-b-0">
                <h4 className="px-4 pt-3.5 pb-1 text-[12px] font-medium tracking-[0.3px] text-muted-foreground sm:px-5">
                  {s.groups[g.where]}
                </h4>
                <ul className="divide-y divide-border">
                  {g.list.map((p) => {
                    const on = p.id === inUse?.id;
                    const sc = scores.get(p.id);
                    const gone = p.available === false;
                    return (
                      <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
                        <span
                          className={cn(
                            "flex size-9 items-center justify-center rounded-xl bg-foreground/8 text-foreground",
                            gone && "opacity-50",
                          )}
                        >
                          <Laptop className="size-4" />
                        </span>
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className={cn("truncate text-[15px] font-medium", gone ? "text-muted-foreground" : "text-foreground")}>
                            {nameOf(p)}
                          </span>
                          <span className="truncate text-[12.5px] text-muted-foreground">
                            {s.kinds[p.kind]} · <span className="font-mono">{p.model}</span>
                          </span>
                          {gone && (
                            <span className="text-[12.5px] text-muted-foreground">{format(s.uninstalled, { model: p.model })}</span>
                          )}
                          {p.kind === "HOST" && !gone && !hostMissing && (
                            <span className="text-[12.5px] text-muted-foreground">{s.autoFound}</span>
                          )}
                          {p.kind === "HOST" && !gone && hostMissing && (
                            <span className="text-[12.5px] text-muted-foreground">
                              {host === "notRunning"
                                ? `${s.hostNotRunning} ${s.startHintOllama}`
                                : `${s.hostNotInstalled} ${format(s.setupHint, { tick: SETUP_LABELS.hostChat })}`}
                            </span>
                          )}
                          {sc && (
                            <span className="text-[12.5px] text-muted-foreground">
                              {format(s.lastScore, { score: `${Math.round(sc.score * 100)}%`, mode: s.modes[sc.mode] })}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {gone ? (
                            <button
                              type="button"
                              disabled={switching !== null}
                              onClick={() => void remove(p)}
                              className={cn(buttonVariants({ variant: "outline", size: "sm" }), "rounded-full")}
                            >
                              {switching === p.id ? "…" : s.remove}
                            </button>
                          ) : (
                            <Link
                              href={`/test?provider=${encodeURIComponent(p.id)}`}
                              className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "rounded-full")}
                            >
                              <Gauge /> {s.testIt}
                            </Link>
                          )}
                          {gone ? null : on ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-3 py-1.5 text-[13px] font-medium text-success-foreground">
                              <Check className="size-3.5" /> {s.inUse}
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={switching !== null || !usable.some((x) => x.id === p.id)}
                              onClick={() => void use(p)}
                              className={cn(buttonVariants({ variant: "outline", size: "sm" }), "rounded-full")}
                            >
                              {switching === p.id ? "…" : s.makeDefault}
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
            {usable.length <= 1 && (
              <div className="flex flex-col gap-1 border-t border-border p-4 text-[13px] leading-[19px] text-muted-foreground sm:px-5">
                <span className="font-medium text-foreground">{usable.length === 0 ? s.noneYet : s.onlyOne}</span>
                <span>{s.howOllama}</span>
                <span>{s.howBrowser}</span>
              </div>
            )}
          </>
        )}
        <p
          role="status"
          className={cn("px-4 pb-3 text-[13px] sm:px-5", !note && "sr-only", note && !note.ok ? "text-destructive" : "text-foreground")}
        >
          {note?.text ?? ""}
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => showSettingsSection("manage-models")}
          className="glass flex items-center gap-3 rounded-2xl p-4 text-left transition-colors hover:bg-foreground/5"
        >
          <span className="flex size-9 items-center justify-center rounded-xl bg-foreground/8 text-foreground">
            <Plus className="size-4" />
          </span>
          <span className="flex-1 text-[15px] font-medium text-foreground">{s.manage}</span>
          <ArrowRight className="size-4 text-muted-foreground" />
        </button>
        <Link href="/test" className="glass flex items-center gap-3 rounded-2xl p-4 transition-colors hover:bg-foreground/5">
          <span className="flex size-9 items-center justify-center rounded-xl bg-foreground/8 text-foreground">
            <Gauge className="size-4" />
          </span>
          <span className="flex-1 text-[15px] font-medium text-foreground">{s.test}</span>
          <ArrowRight className="size-4 text-muted-foreground" />
        </Link>
      </div>

      {f && (
        <div className="glass flex flex-col gap-3 rounded-3xl p-5">
          <div className="flex flex-col">
            <span className="text-[15px] font-semibold text-foreground">{s.helpers}</span>
            <span className="text-[13.5px] text-muted-foreground">{downText ?? s.helpersHint}</span>
          </div>
          {!downText && (
            <ul className="grid gap-2 sm:grid-cols-2">
              {HELPERS.map((key) => {
                const state = featureState(status, key);
                const ready = state === "ready";
                return (
                  <li key={key} className="flex items-center justify-between gap-3 rounded-2xl bg-foreground/5 px-3.5 py-2.5">
                    <span className="flex min-w-0 flex-col">
                      <span className="text-[14px] font-medium text-foreground">{s.helperItems[key]}</span>
                      {!ready && (
                        <span className="text-[12px] text-muted-foreground">
                          {state === "notRunning" ? startHint(key) : format(s.setupHint, { tick: SETUP_LABELS[key] })}
                        </span>
                      )}
                    </span>
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-2.5 py-1 text-[12px] font-medium",
                        ready ? "bg-success/15 text-success-foreground" : "bg-foreground/8 text-muted-foreground",
                      )}
                    >
                      {ready ? s.ready : state === "notRunning" ? s.notRunning : s.notInstalled}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {!downText && anyNotRunning && (
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void tryAgain()}
                aria-busy={checking || undefined}
                className={cn(buttonVariants({ variant: "outline", size: "sm" }), "rounded-full", checking && "opacity-60")}
              >
                {s.retry}
              </button>
              <p role="status" className="text-[12.5px] text-muted-foreground">
                {still ? msgs.app.setup.stillNotRunning : null}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** SettingsDto.outputLanguage: English, Khmer (translated from English) or both side by side. */
export function AnswerLanguage() {
  const s = useMessages().settings.language;
  const [value, setValue] = useState<OutputLanguage | null>(null);
  // Khmer answers are translated from English on this computer: without the translation model only English works.
  const noKhmer = useFeatureText("translation");
  const reasonId = useId();

  useEffect(() => {
    let alive = true;
    api
      .get<SettingsDto>("/api/settings")
      .then((x) => alive && setValue(x.outputLanguage))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const pick = async (next: OutputLanguage) => {
    const prev = value;
    setValue(next);
    try {
      const x = await api.patch<SettingsDto>("/api/settings", { outputLanguage: next });
      setValue(x.outputLanguage);
    } catch {
      setValue(prev);
    }
  };

  return (
    <div className="glass flex flex-wrap items-center gap-4 rounded-3xl p-5">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-[15px] font-semibold text-foreground">{s.answer}</span>
        <span className="text-[13.5px] text-muted-foreground">{s.answerHint}</span>
        {noKhmer && (
          <span id={reasonId} className="mt-1 text-[13px] text-muted-foreground">
            {noKhmer}
          </span>
        )}
      </div>
      <div role="radiogroup" aria-label={s.answer} className="flex gap-1 rounded-full bg-foreground/5 p-1">
        {(["EN", "KM", "BOTH"] as const).map((o) => {
          // aria-disabled, not disabled: the button stays in the tab order so its reason can be read out.
          const noTranslation = o !== "EN" && noKhmer !== null;
          const off = value === null || noTranslation;
          return (
            <button
              key={o}
              type="button"
              role="radio"
              aria-checked={value === o}
              aria-disabled={off}
              aria-describedby={noTranslation ? reasonId : undefined}
              title={noTranslation ? (noKhmer ?? undefined) : undefined}
              onClick={() => !off && void pick(o)}
              className={cn(
                "rounded-full px-3.5 py-1.5 text-[13.5px] font-medium transition-colors aria-disabled:cursor-not-allowed aria-disabled:opacity-40",
                value === o ? "bg-surface-raised text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {s.answerOptions[o]}
            </button>
          );
        })}
      </div>
    </div>
  );
}
