"use client";

import { ArrowRight, ShieldOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { format } from "@/i18n/messages";
import { useLocale, useMessages } from "@/i18n/provider";
import { loadRules, noticeRulesOff, openRulesPanel, ruleText, rulesOffOf, useRules } from "@/lib/rules";

/**
 * The small "rules off" mark under an answer that was made with rules switched off (MessageMeta.rulesOff, saved with
 * the message). Click: which rules, and a way into the panel. Renders nothing for an answer made with every rule on.
 */
export function RulesOffMark({ meta }: { meta: unknown }) {
  const ids = noticeRulesOff(rulesOffOf(meta));
  const m = useMessages().rules;
  const locale = useLocale();
  const { data } = useRules();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) void loadRules();
  }, [open]);

  if (ids.length === 0) return null;
  const all = data?.groups.flatMap((g) => g.rules) ?? [];
  const titleOf = (id: string) => {
    const r = all.find((x) => x.id === id);
    return r ? ruleText(r.title, locale) : id;
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        ref={trigger}
        aria-label={ids.length === 1 ? m.markAriaOne : format(m.markAria, { count: ids.length })}
        className="relative ml-1 flex h-[26px] items-center gap-[5px] rounded-full border border-brand-orange-line/60 bg-brand-orange-soft px-2.5 text-[11.5px] font-semibold text-orange-foreground outline-none transition-colors after:absolute after:-inset-y-[9px] after:inset-x-0 hover:bg-brand-orange/20 focus-visible:ring-3 focus-visible:ring-ring/60"
      >
        <ShieldOff aria-hidden className="size-3" strokeWidth={2.2} />
        {m.mark}
        <span className="tabular-nums opacity-80">· {ids.length}</span>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} className="w-[min(300px,calc(100vw-24px))] gap-1 rounded-2xl p-1.5">
        <PopoverTitle className="px-2.5 pt-2 pb-1 text-[12.5px] font-semibold text-muted-foreground">{m.markTitle}</PopoverTitle>
        <ul className="flex flex-col px-1">
          {ids.map((id) => (
            <li key={id} className="flex items-start gap-2 rounded-lg px-1.5 py-1.5 text-[13.5px] leading-[19px] text-foreground">
              <span aria-hidden className="mt-[7px] size-[6px] shrink-0 rounded-full bg-orange-foreground dark:bg-brand-orange" />
              {titleOf(id)}
            </li>
          ))}
        </ul>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            openRulesPanel(ids[0], trigger.current);
          }}
          className="mt-0.5 flex h-9 items-center justify-between gap-2 rounded-xl border-t border-border px-2.5 text-[13px] font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/60"
        >
          {m.markOpen}
          <ArrowRight aria-hidden className="size-3.5" />
        </button>
      </PopoverContent>
    </Popover>
  );
}
