"use client";

import { Info } from "lucide-react";
import { useState } from "react";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { citedSources } from "@/lib/citations";
import { noticeRulesOff, rulesOffOf } from "@/lib/rules";
import type { MessageDto } from "@/types/api";

const DASH = "–";

const secs = (ms: number | null | undefined) => (ms == null ? null : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/**
 * "How this answer was made": what the harness did for one answer, in plain words, from the saved MessageMeta only.
 * Never shows prompt text, guard rule ids or pattern names (the card must not help anyone probe the rules). A missing
 * value is a dash (browser models and stopped turns have no numbers).
 */
export function AnswerTrace({
  message,
  showSpeed,
  askedIn,
}: {
  message: MessageDto;
  showSpeed: boolean;
  /** The question's language (saved on the user message, not on the answer). */
  askedIn?: string | null;
}) {
  const m = useMessages().app.chat.trace;
  const [open, setOpen] = useState(false);
  const { meta } = message;
  const st = meta.stats;

  const rows: [string, string][] = [];
  rows.push([m.path, meta.pipeline ? m.paths[meta.pipeline] : DASH]);
  rows.push([
    m.model,
    meta.model
      ? meta.providerKind
        ? format(m.modelWhere, { model: meta.model, where: m.where[meta.providerKind] })
        : meta.model
      : DASH,
  ]);
  if (showSpeed) {
    const tps = st?.tokensPerSec != null ? format(m.tps, { tps: Math.round(st.tokensPerSec) }) : null;
    const parts = [
      secs(st?.ttftMs) && format(m.firstWord, { time: secs(st?.ttftMs) ?? "" }),
      tps,
      secs(st?.totalMs) && format(m.total, { time: secs(st?.totalMs) ?? "" }),
    ].filter(Boolean);
    rows.push([m.speed, parts.length ? parts.join(" · ") : DASH]);
    rows.push([
      m.size,
      st?.promptTokens != null || st?.outputTokens != null
        ? format(m.sizeValue, { sent: st?.promptTokens ?? DASH, written: st?.outputTokens ?? DASH })
        : DASH,
    ]);
  }
  if (meta.contextWindow && meta.estimatedPromptTokens != null) {
    rows.push([
      m.context,
      format(m.contextValue, {
        used: meta.estimatedPromptTokens.toLocaleString(),
        total: meta.contextWindow.toLocaleString(),
        pct: Math.round((meta.estimatedPromptTokens / meta.contextWindow) * 100),
      }),
    ]);
  }
  const given = meta.sources.length;
  const cited = citedSources(meta.sources, meta.grounding).length;
  rows.push([m.sources, given ? format(m.sourcesValue, { given, cited }) : m.none]);
  const g = meta.grounding;
  if (g && g.sentences.length > 0) {
    const ok = g.sentences.filter((s) => s.supported).length;
    rows.push([m.check, format(m.checkValue, { ok, total: g.sentences.length, level: m.levels[g.level] })]);
  } else {
    rows.push([m.check, g ? m.levels[g.level] : DASH]);
  }
  if (meta.tools.length) {
    rows.push([m.tools, meta.tools.map((t) => `${m.toolNames[t.tool]}: ${t.output}`).join(" · ")]);
  }
  const action = meta.guard?.action;
  rows.push([m.safety, action && action !== "ALLOW" ? m.guard[action] : m.guard.ALLOW]);
  if (meta.finishReason === "LENGTH" || meta.finishReason === "LOOP_STOP") rows.push([m.cutShort, m.cut[meta.finishReason]]);
  const off = noticeRulesOff(rulesOffOf(meta));
  if (off.length) rows.push([m.rulesOff, off.length === 1 ? m.rulesOffOne : format(m.rulesOffMany, { count: off.length })]);
  // Custom instructions: used or not, in plain words (never their text, never guard categories).
  const ci = meta.customInstructions;
  if (ci) {
    const removed = ci.removed ?? 0;
    const reasons = m.instructionsReasons as Record<string, string>;
    rows.push([
      m.instructions,
      ci.used
        ? removed === 0
          ? m.instructionsUsed
          : removed === 1
            ? m.instructionsUsedOne
            : format(m.instructionsUsedMany, { count: removed })
        : format(m.instructionsNot, { reason: reasons[ci.reason] ?? m.instructionsReasons.OTHER }),
    ]);
  }
  const lang = (l: string | null | undefined) => (l ? (m.langs as Record<string, string>)[l] ?? l : DASH);
  rows.push([
    m.language,
    `${format(m.languageValue, { asked: lang(askedIn ?? meta.inputLanguage), answered: lang(meta.outputLanguage) })}${
      message.originalContent ? ` · ${m.translatedByApp}` : ""
    }`,
  ]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={m.button}
        title={m.button}
        className="flex size-[30px] items-center justify-center rounded-[15px] text-icon transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/60"
      >
        <Info size={15} aria-hidden />
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} className="w-[min(340px,calc(100vw-24px))] gap-1 rounded-2xl p-3">
        <PopoverTitle className="pb-1 text-[13px] font-semibold text-foreground">{m.title}</PopoverTitle>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[12.5px] leading-[17px]">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-words text-foreground">{v}</dd>
            </div>
          ))}
        </dl>
      </PopoverContent>
    </Popover>
  );
}
