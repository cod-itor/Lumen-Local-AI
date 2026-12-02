"use client";

import { Plus, ShieldCheck } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { SettingsDto } from "@/types/api";

/** The server's limit, counted in characters (code points), as the backend counts. */
export const INSTRUCTIONS_MAX = 1500;
const lengthOf = (v: string) => [...v].length;

type Saved = { aboutMe: string; howToAnswer: string };

function Field({
  label,
  hint,
  placeholder,
  value,
  examples,
  onChange,
}: {
  label: string;
  hint: string;
  placeholder: string;
  value: string;
  examples: readonly string[];
  onChange: (v: string) => void;
}) {
  const t = useMessages().settings.personalize;
  const id = useId();
  const count = lengthOf(value);
  const over = count > INSTRUCTIONS_MAX;
  const add = (text: string) => onChange(value.trim() ? `${value.replace(/\s+$/, "")}\n${text}` : text);

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="flex flex-col">
        <span className="text-[15px] font-medium text-foreground">{label}</span>
        <span id={`${id}-hint`} className="text-[13px] text-muted-foreground">
          {hint}
        </span>
      </label>
      <textarea
        id={id}
        value={value}
        rows={4}
        placeholder={placeholder}
        aria-invalid={over || undefined}
        aria-describedby={`${id}-hint ${id}-count`}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          "min-h-24 w-full resize-y rounded-2xl border bg-background/60 px-3.5 py-2.5 text-[14px] leading-[21px] text-foreground",
          "placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
          over ? "border-destructive" : "border-border",
        )}
      />
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t.examples}>
          {examples.map((ex) => {
            const used = value.includes(ex);
            return (
              <button
                key={ex}
                type="button"
                disabled={used}
                onClick={() => add(ex)}
                className="inline-flex max-w-full items-center gap-1 rounded-full border border-border px-2.5 py-1 text-left text-[12.5px] text-foreground-secondary transition-colors hover:bg-accent disabled:opacity-40 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-ring"
              >
                <Plus aria-hidden className="size-3 shrink-0" />
                <span>{ex}</span>
              </button>
            );
          })}
        </div>
        <span
          id={`${id}-count`}
          className={cn("ml-auto shrink-0 text-[12px] tabular-nums", over ? "text-destructive" : "text-muted-foreground")}
        >
          {over ? format(t.tooLong, { max: INSTRUCTIONS_MAX }) : format(t.counter, { count, max: INSTRUCTIONS_MAX })}
        </span>
      </div>
    </div>
  );
}

/** Settings → Custom instructions: "About me" and "How should Lumen answer?" (SettingsDto.aboutMe / howToAnswer). */
export function CustomInstructions() {
  const t = useMessages().settings.personalize;
  const [saved, setSaved] = useState<Saved | null>(null);
  const [draft, setDraft] = useState<Saved>({ aboutMe: "", howToAnswer: "" });
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .get<SettingsDto>("/api/settings")
      .then((s) => {
        if (!alive) return;
        const v = { aboutMe: s.aboutMe ?? "", howToAnswer: s.howToAnswer ?? "" };
        setSaved(v);
        setDraft(v);
      })
      .catch(() => alive && setLoadFailed(true));
    return () => {
      alive = false;
    };
  }, [attempt]);

  if (loadFailed)
    return (
      <div className="glass flex flex-wrap items-center gap-3 rounded-3xl p-5">
        <p className="text-[13.5px] text-muted-foreground">{t.loadFailed}</p>
        <Button
          variant="outline"
          size="sm"
          className="rounded-full"
          onClick={() => {
            setLoadFailed(false);
            setAttempt((n) => n + 1);
          }}
        >
          {t.retry}
        </Button>
      </div>
    );
  if (!saved)
    return (
      <p role="status" className="text-[13.5px] text-muted-foreground">
        {t.loading}
      </p>
    );

  const changed = draft.aboutMe.trim() !== saved.aboutMe.trim() || draft.howToAnswer.trim() !== saved.howToAnswer.trim();
  const tooLong = lengthOf(draft.aboutMe) > INSTRUCTIONS_MAX || lengthOf(draft.howToAnswer) > INSTRUCTIONS_MAX;

  const save = async () => {
    setSaving(true);
    setNote(null);
    try {
      // A blank text clears the instruction on the server (null would mean "unchanged").
      const s = await api.patch<SettingsDto>("/api/settings", { aboutMe: draft.aboutMe, howToAnswer: draft.howToAnswer });
      const v = { aboutMe: s.aboutMe ?? "", howToAnswer: s.howToAnswer ?? "" };
      setSaved(v);
      setDraft(v);
      setNote({ ok: true, text: t.saved });
    } catch {
      setNote({ ok: false, text: t.saveFailed });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="glass flex flex-col gap-5 rounded-3xl p-5 sm:p-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed && !tooLong && !saving) void save();
      }}
    >
      <p className="flex items-start gap-2 text-[13px] leading-[19px] text-muted-foreground">
        <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
        {t.scope}
      </p>
      <Field
        label={t.aboutMe}
        hint={t.aboutMeHint}
        placeholder={t.aboutMePlaceholder}
        value={draft.aboutMe}
        examples={t.aboutExamples}
        onChange={(aboutMe) => setDraft((d) => ({ ...d, aboutMe }))}
      />
      <Field
        label={t.howToAnswer}
        hint={t.howToAnswerHint}
        placeholder={t.howToAnswerPlaceholder}
        value={draft.howToAnswer}
        examples={t.howExamples}
        onChange={(howToAnswer) => setDraft((d) => ({ ...d, howToAnswer }))}
      />
      <div className="flex flex-wrap items-center justify-end gap-3">
        <span role="status" className={cn("text-[13px]", note?.ok === false ? "text-destructive" : "text-muted-foreground")}>
          {note?.text}
        </span>
        <Button type="submit" className="rounded-full" disabled={!changed || tooLong || saving}>
          {saving ? t.saving : t.save}
        </Button>
      </div>
    </form>
  );
}
