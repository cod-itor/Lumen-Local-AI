"use client";

import { ChevronRight, ShieldCheck } from "lucide-react";
import { useEffect } from "react";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { loadRules, noticeRulesOff, openRulesPanel, useRules } from "@/lib/rules";
import { RulesPanel } from "./rules-panel";

/** Settings → Privacy: one row that opens the rules panel and says whether anything is off. Mounts the panel. */
export function RulesSettingsEntry() {
  const m = useMessages().rules;
  const { status, disabled, panelOpen } = useRules();

  useEffect(() => {
    void loadRules();
  }, []);

  const off = noticeRulesOff(disabled).length;
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={panelOpen}
        onClick={(e) => openRulesPanel(null, e.currentTarget)}
        className="glass flex w-full items-center gap-4 rounded-2xl p-4 text-left outline-none transition-transform duration-160 ease-out-smooth hover:-translate-y-px focus-visible:ring-3 focus-visible:ring-ring/60 sm:px-5"
      >
        <span aria-hidden className="relative flex size-9 shrink-0 items-center justify-center rounded-xl bg-foreground/8 text-foreground">
          <ShieldCheck className="size-[18px]" strokeWidth={1.9} />
          {off > 0 && <span className="absolute -top-0.5 -right-0.5 size-[9px] rounded-full bg-orange-foreground dark:bg-brand-orange" />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex flex-wrap items-center gap-x-2 text-[15px] font-medium text-foreground">
            {m.title}
            {status === "ready" && (
              <span
                className={
                  off
                    ? "rounded-full bg-brand-orange-soft px-2 py-0.5 text-[11.5px] font-semibold text-orange-foreground"
                    : "text-[12.5px] font-normal text-subtle"
                }
              >
                {off ? format(m.groupOff, { count: off }) : m.settingsAllOn}
              </span>
            )}
          </span>
          <span className="text-[13px] text-muted-foreground">{m.settingsDetail}</span>
        </span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </button>
      <RulesPanel />
    </>
  );
}
