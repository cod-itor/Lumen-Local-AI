"use client";

import { ShieldCheck } from "lucide-react";
import { useEffect } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { loadRules, noticeRulesOff, openRulesPanel, useRules } from "@/lib/rules";
import { RulesPanel } from "./rules-panel";

/**
 * The composer's shield ("the guardrail on the chatbot bar"): same 34 px round control as the composer's "+" and mic,
 * with a small orange dot while any rule is off. Opens the rules panel, and mounts it, so a page with a composer has
 * exactly one.
 */
export function RulesButton() {
  const m = useMessages().rules;
  const { disabled, panelOpen } = useRules();
  const off = noticeRulesOff(disabled).length;
  const label = off ? format(m.buttonOff, { count: off }) : m.button;

  // Read once so the dot is right before the panel is ever opened.
  useEffect(() => {
    void loadRules();
  }, []);

  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={panelOpen}
              aria-label={label}
              onClick={(e) => openRulesPanel(null, e.currentTarget)}
              className="relative flex size-[34px] shrink-0 items-center justify-center rounded-[17px] text-icon outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/60"
            />
          }
        >
          <ShieldCheck aria-hidden className="size-[18px]" strokeWidth={1.8} />
          {off > 0 && (
            <span aria-hidden className="absolute top-[5px] right-[5px] size-2 rounded-full bg-orange-foreground ring-2 ring-[var(--bg-to)] dark:bg-brand-orange" />
          )}
        </TooltipTrigger>
        <TooltipContent side="top">{label}</TooltipContent>
      </Tooltip>
      {/* The panel is portalled, but React events still bubble to the composer's <form> (click focuses the message box,
          drop and paste attach files). Keydown is left alone so the panel's own Escape keeps working. */}
      <span
        className="contents"
        onClick={stop}
        onDragEnter={stop}
        onDragOver={stop}
        onDragLeave={stop}
        onDrop={stop}
        onPaste={stop}
      >
        <RulesPanel />
      </span>
    </>
  );
}

const stop = (e: React.SyntheticEvent) => e.stopPropagation();
