"use client";

import { Moon, MoveHorizontal, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useState } from "react";
import { ChatWidthDialog } from "@/components/app/chat-width-dialog";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/i18n/provider";
import { useChatWidth } from "@/lib/chat-width";
import {
  ANSWER_MEASURES,
  ANSWER_SIZES,
  answerStyle,
  setReadingComfort,
  useReadingComfort,
} from "@/lib/reading-comfort";
import { useHydrated } from "@/lib/use-hydrated";
import { cn } from "@/lib/utils";

/** Theme + chat width, with the same live width dialog as the app. */
export function AppearanceSettings() {
  const { resolvedTheme: saved, setTheme } = useTheme();
  const resolvedTheme = useHydrated() ? saved : undefined; // known only after hydration
  const width = useChatWidth();
  const [open, setOpen] = useState(false);
  const t = useMessages().settings.appearance;
  const themes = [
    { id: "dark", label: t.dark, icon: Moon },
    { id: "light", label: t.light, icon: Sun },
  ] as const;

  return (
    <div className="glass flex flex-col divide-y divide-border rounded-3xl">
      <div className="flex flex-wrap items-center gap-4 p-5">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-[15px] font-semibold text-foreground">{t.theme}</span>
          <span className="text-[13.5px] text-muted-foreground">{t.themeHint}</span>
        </div>
        <div role="radiogroup" aria-label={t.theme} className="flex gap-1 rounded-full bg-foreground/5 p-1">
          {themes.map((t) => {
            const on = resolvedTheme === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setTheme(t.id)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13.5px] font-medium transition-colors",
                  on ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <t.icon className="size-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-4 p-5">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-[15px] font-semibold text-foreground">{t.chatWidth}</span>
          <span className="text-[13.5px] text-muted-foreground">
            {t.chatWidthHint} · <span className="tabular-nums">{width}px</span>
          </span>
        </div>
        <Button variant="outline" className="rounded-full" onClick={() => setOpen(true)}>
          <MoveHorizontal /> {t.adjust}
        </Button>
      </div>
      <ReadingComfortRows />
      <ChatWidthDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}

/** Answer text size and line width (lib/reading-comfort), with a sample answer line that changes as you pick. */
function ReadingComfortRows() {
  const t = useMessages().settings.appearance;
  const reading = useReadingComfort();
  const hydrated = useHydrated(); // the saved choice is known only in the browser
  return (
    <>
      <div className="flex flex-wrap items-center gap-4 p-5">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-[15px] font-semibold text-foreground">{t.textSize}</span>
          <span className="text-[13.5px] text-muted-foreground">{t.textSizeHint}</span>
        </div>
        <Segmented
          label={t.textSize}
          options={ANSWER_SIZES.map((id) => ({ id, label: t.sizes[id] }))}
          value={hydrated ? reading.size : null}
          onChange={(size) => setReadingComfort({ size })}
        />
      </div>
      <div className="flex flex-wrap items-center gap-4 p-5">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-[15px] font-semibold text-foreground">{t.lineWidth}</span>
          <span className="text-[13.5px] text-muted-foreground">{t.lineWidthHint}</span>
        </div>
        <Segmented
          label={t.lineWidth}
          options={ANSWER_MEASURES.map((id) => ({ id, label: t.measures[id] }))}
          value={hydrated ? reading.measure : null}
          onChange={(measure) => setReadingComfort({ measure })}
        />
      </div>
      <div className="p-5" aria-hidden>
        <p style={answerStyle} className="text-[15.5px] leading-[26px] text-foreground">
          {t.readingPreview}
        </p>
      </div>
    </>
  );
}

/** A row of radio buttons (arrow keys move and pick, like a native radio group). */
function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { id: T; label: string }[];
  value: T | null;
  onChange: (v: T) => void;
}) {
  const pick = (i: number, el: HTMLElement) => {
    const n = (i + options.length) % options.length;
    onChange(options[n].id);
    (el.parentElement?.children[n] as HTMLElement | undefined)?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1 rounded-full bg-foreground/5 p-1">
      {options.map((o, i) => {
        const on = value === o.id;
        return (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on || (value === null && i === 0) ? 0 : -1}
            onClick={() => onChange(o.id)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                e.preventDefault();
                pick(i + 1, e.currentTarget);
              } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                e.preventDefault();
                pick(i - 1, e.currentTarget);
              }
            }}
            className={cn(
              "inline-flex items-center rounded-full px-3 py-1.5 text-[13px] font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/60",
              on ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
