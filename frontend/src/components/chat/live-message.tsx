"use client";

import { motion } from "motion/react";
import { useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { Icon } from "@/components/icon";
import { RulesOffMark } from "@/components/rules/rules-off-mark";
import { useMessages, useTranslate } from "@/i18n/provider";
import { cn } from "@/lib/utils";
import type { MessageDto, SourceDto, SuggestionDto } from "@/types/api";
import { riseItem, useCopy } from "./assistant-answer";
import { citedSources, stripCitations } from "@/lib/citations";
import { citedFiles, DocCitations, markerLabels } from "./doc-citations";
import { SourcesHint } from "./answer-sources";
import { Markdown, type Unsupported } from "./markdown";
import type { FollowUp } from "@/lib/followups";
import { AnswerTrace } from "./answer-trace";
import { OPEN_AS_PAGE, OpenAsPage } from "./page-card";
import { FeedbackButtons, TranslateButton, translateAnswer, translateTarget, type TranslateError } from "./answer-feedback";
import { featureState, useOptionalStatus } from "@/lib/status";
import { joinedText } from "@/lib/continuation";
import { ReadAloudButton } from "./read-aloud";
import { sourceHref } from "@/lib/source-url";
import { answerStyle } from "@/lib/reading-comfort";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { format } from "@/i18n/messages";
import type { ProviderDto } from "@/types/api";

const btn =
  "flex size-[30px] items-center justify-center rounded-[15px] text-icon transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40";

/** A saved assistant message (MessageDto): Markdown, status, suggestions, speed, actions, versions. */
export function LiveAssistantMessage({
  message,
  version,
  onVersion,
  onRegenerate,
  busy,
  showSpeed,
  onCite,
  onWebSearch,
  appear = true,
  onShowSources,
  sourcesId,
  markCited = null,
  followUps,
  models,
  askedIn,
  continued,
}: {
  /** Earlier parts of this answer when it continues a cut-off one ("Continue"): drawn above it, one action row. */
  continued?: MessageDto[];
  /** Answer again with another model: the person's models that can answer now (shown when more than one). */
  models?: { list: ProviderDto[]; onPick: (provider: ProviderDto) => void };
  /** The question's language, for "How this answer was made". */
  askedIn?: string | null;
  /** One-tap follow-ups (newest answer only): the chips and what a tap sends. Hidden while busy. */
  followUps?: { items: FollowUp[]; onSend: (phrase: string) => void };
  /** General chat: the web sources live in the side card; under the answer only a small hint that opens it. */
  onShowSources?: () => void;
  /** id of the sources card (aria-controls of the hint). */
  sourcesId?: string;
  /** Source number the person points at in the sources card: its citing sentences get a faint mark. */
  markCited?: number | null;
  /** false: the message replaces text already on screen (the streamed answer), so it shows without the entrance. */
  appear?: boolean;
  /**
   * "Check with web search" (TURN_ON / VERIFY_WITH_WEB_SEARCH): set only while the Rules panel has web search off; it
   * opens the panel. Without it those actions are not shown (chat turns search by default).
   */
  onWebSearch?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  /** Opens a cited source (Documents: the file viewer at the passage; `passages` = that file's cited passages, to step through). */
  onCite?: (source: SourceDto, passages?: SourceDto[]) => void;
  message: MessageDto;
  version: { index: number; count: number };
  onVersion: (delta: -1 | 1) => void;
  onRegenerate: () => void;
  busy: boolean;
  showSpeed: boolean;
}) {
  const m = useMessages();
  const t = useTranslate();
  const live = m.app.chat.live;
  const [copied, copy] = useCopy();
  const { meta, status } = message;
  const support = meta.guard?.action === "SUPPORT";
  const stats = meta.stats;
  const docSources = meta.sources.filter((s) => s.kind === "DOC");
  // Only the sources the answer actually cites (their number appears in grounding.sentences[].citations).
  const webSources = citedSources(
    meta.sources.filter((s) => s.kind === "WEB" && s.url && /^https?:\/\//i.test(s.url)),
    meta.grounding,
  );
  const grounded = meta.pipeline === "RAG" || meta.pipeline === "WEB";
  const files = citedFiles(citedSources(docSources, meta.grounding));
  const citeLabels = markerLabels(files, docSources, live.cite);
  const openFile = (src: SourceDto) => {
    const file = files.find((f) => f.sources.some((x) => x.n === src.n));
    onCite?.(src, file?.sources);
  };
  const cite = onCite && docSources.length ? (n: number) => {
    const src = meta.sources.find((s) => s.n === n);
    if (src) openFile(src);
  } : undefined;
  const level = meta.grounding?.level;
  const [showOriginal, setShowOriginal] = useState(false);
  // "Translate this answer": its own state (Show original keeps working on originalContent).
  const statusCtx = useOptionalStatus();
  const trTarget = translateTarget(message, featureState(statusCtx, "translation") === "ready");
  const [translation, setTranslation] = useState<string | null>(null);
  const [trOn, setTrOn] = useState(false);
  const [trLoading, setTrLoading] = useState(false);
  const [trError, setTrError] = useState<TranslateError | null>(null);
  const toggleTranslation = async () => {
    setTrError(null);
    if (trOn) return setTrOn(false);
    if (translation != null) return setTrOn(true);
    if (!trTarget) return;
    setTrLoading(true);
    const r = await translateAnswer(message.id, trTarget);
    setTrLoading(false);
    if ("error" in r) return setTrError(r.error);
    setTranslation(r.text);
    setTrOn(true);
  };
  // Offsets point into originalContent when the answer was translated (FRONTEND.md §6.2).
  const base = message.originalContent ?? message.content;
  const shown = showOriginal && message.originalContent ? message.originalContent : message.content;
  const unsupported: Unsupported[] =
    grounded && meta.grounding && shown === base
      ? meta.grounding.sentences
          .filter((s) => !s.supported && s.end > s.start)
          .map((s) => ({
            text: matchable(base.slice(s.start, s.end)),
            title: live.issues[s.issue ?? "LOW_SUPPORT"],
          }))
          .filter((u) => u.text.length >= 12)
      : [];
  const km0 = meta.outputLanguage === "BOTH" ? message.translations?.KM : undefined;
  // General chat (no document citations): no inline [n] markers; the stored text keeps them (display and copy only).
  const plain = !onCite;
  const display = plain ? stripCitations(shown) : shown;
  const km = km0 && plain ? stripCitations(km0) : km0;
  const marked: Unsupported[] =
    markCited != null && meta.grounding && shown === base
      ? meta.grounding.sentences
          .filter((s) => s.citations.includes(markCited) && s.end > s.start)
          .map((s) => ({ text: matchable(base.slice(s.start, s.end)), title: "", kind: "marked" as const }))
          .filter((u) => u.text.length >= 12)
      : [];
  const spans = marked.length ? [...unsupported, ...marked] : unsupported;
  const hint = !!onShowSources && webSources.length > 0;

  return (
    <motion.div variants={riseItem} initial={appear ? "hidden" : false} animate="show" className="flex w-full flex-col items-start gap-[12px]">
      {status === "ABSTAINED" && <Badge icon="globe">{live.abstained}</Badge>}
      <div
        // Reading comfort (Settings → Appearance): text size and line width, per browser.
        style={answerStyle}
        className={cn(
          "w-full",
          (status === "BLOCKED" || support) && "rounded-[18px] border border-border bg-surface-muted/60 px-4 py-3",
        )}
      >
        {continued?.map((part) => (
          <div key={part.id} lang={part.meta.outputLanguage === "KM" ? "km" : undefined}>
            <Markdown text={plain ? stripCitations(part.content) : part.content} />
            <div role="separator" aria-label={live.continued} className="my-3 flex items-center gap-2 text-[11.5px] text-subtle">
              <span className="h-px flex-1 bg-border" />
              <span aria-hidden>{live.continued}</span>
              <span className="h-px flex-1 bg-border" />
            </div>
          </div>
        ))}
        {km ? (
          <div className="grid gap-5 sm:grid-cols-2">
            <Markdown text={display} onCite={cite} citeLabels={citeLabels} unsupported={spans} />
            <div lang="km" className="border-border max-sm:border-t max-sm:pt-4 sm:border-l sm:pl-5">
              <Markdown text={km} onCite={cite} citeLabels={citeLabels} />
            </div>
          </div>
        ) : trOn && translation != null && trTarget ? (
          <div lang={trTarget === "KM" ? "km" : "en"}>
            <Markdown text={plain ? stripCitations(translation) : translation} onCite={cite} citeLabels={citeLabels} />
          </div>
        ) : (
          <div lang={shown === message.content && meta.outputLanguage === "KM" ? "km" : undefined}>
            <Markdown text={display} onCite={cite} citeLabels={citeLabels} unsupported={spans} />
          </div>
        )}
      </div>

      {trOn && translation != null && (
        <p className="-mt-1 text-[12px] text-foreground/70">{live.translatedNote}</p>
      )}
      {trError && (
        <p role="alert" className="-mt-1 text-[12px] text-destructive">
          {trError === "unavailable"
            ? m.app.chat.actions.translateUnavailable
            : trError === "busy"
              ? m.app.chat.actions.translateBusy
              : m.app.chat.actions.translateFailed}
        </p>
      )}
      {meta.translatedFrom && !trOn && (
        <p className="-mt-1 text-[12px] text-foreground/70">{live.translatedByApp}</p>
      )}
      {message.originalContent && !trOn && (
        <div className="-mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          {/* The shown text is a machine translation (e.g. NLLB once wrote "Mr Trump" built Angkor Wat). */}
          {!showOriginal && <p className="text-[12px] text-foreground/70">{live.translatedNote}</p>}
          <button
            type="button"
            onClick={() => setShowOriginal((v) => !v)}
            className="text-[12px] font-medium text-foreground/70 underline underline-offset-2 hover:text-foreground"
          >
            {showOriginal ? live.showTranslation : live.showOriginal}
          </button>
        </div>
      )}

      {meta.tools.length > 0 && (
        <div className="flex w-full max-w-[420px] flex-col gap-1 rounded-[14px] border border-border px-3.5 py-2.5">
          <span className="text-[11.5px] font-semibold tracking-[0.2px] text-subtle">{live.calculated}</span>
          {meta.tools.map((tool, i) => (
            <span key={i} className="font-mono text-[12.5px] leading-[18px] text-foreground-secondary">
              {tool.tool === "CALCULATOR" || tool.tool === "UNIT" ? `${tool.input} = ${tool.output}` : `${tool.input}: ${tool.output}`}
            </span>
          ))}
        </div>
      )}

      {files.length > 0 && onCite && (
        <DocCitations files={files} checked={level === "GROUNDED"} onOpen={(f) => onCite(f.sources[0], f.sources)} />
      )}

      {hint && <SourcesHint sources={webSources} checked={level === "GROUNDED"} onOpen={onShowSources!} controls={sourcesId} />}

      {webSources.length > 0 && !hint && (
        <div className="flex flex-wrap gap-2">
          {webSources.map((src) => {
            const href = sourceHref(src.url);
            const inner = (
              <>
                <span className="text-[11px] font-semibold text-muted-foreground">{src.n}</span>
                <Icon name="globe" size={13} />
                <span className="max-w-[220px] truncate text-[12px] font-medium whitespace-nowrap">
                  {src.siteName || src.title}
                  {src.publishedAt && ` · ${src.publishedAt.slice(0, 10)}`}
                </span>
              </>
            );
            // An engine redirect (older answers) is plain text, never a link (lib/source-url).
            return href ? (
              <a
                key={src.n}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                title={src.snippet}
                className="flex max-w-full items-center gap-[6px] rounded-full border-[1.5px] border-border px-3 py-[6px] text-foreground transition-colors hover:bg-accent"
              >
                {inner}
              </a>
            ) : (
              <span
                key={src.n}
                title={m.app.chat.sources.linkNotSaved}
                className="flex max-w-full items-center gap-[6px] rounded-full border-[1.5px] border-dashed border-border px-3 py-[6px] text-muted-foreground"
              >
                {inner}
                <span className="sr-only">({m.app.chat.sources.linkNotSaved})</span>
              </span>
            );
          })}
        </div>
      )}

      {/* Checked: folded into the sources hint (general chat) or the file chips (Documents). Warnings keep their own line. */}
      {grounded && ((level === "GROUNDED" && !hint && !(files.length > 0 && onCite)) || level === "PARTIAL" || level === "UNGROUNDED") && (
        <span
          className={cn(
            "flex items-center gap-[6px] text-[12px] font-medium",
            level === "GROUNDED" ? "text-subtle" : "text-orange-foreground",
          )}
        >
          <span
            className={cn(
              "size-[7px] rounded-full",
              level === "GROUNDED" ? "bg-emerald-500" : level === "PARTIAL" ? "bg-brand-orange" : "bg-destructive",
            )}
          />
          {live.grounding[level]}
        </span>
      )}

      {status === "STOPPED" && <Badge>{live.stopped}</Badge>}
      {meta.grounding?.hasSpecificFacts && meta.pipeline === "CHAT" && (
        <p className="flex flex-wrap items-center gap-2 text-[12px] text-subtle">
          {live.specificFacts}
          {onWebSearch && !meta.suggestions.some((x) => x.type === "VERIFY_WITH_WEB_SEARCH") && (
            <button
              type="button"
              onClick={onWebSearch}
              disabled={busy}
              className="font-medium text-foreground underline underline-offset-2 disabled:opacity-40"
            >
              {live.checkWithWeb}
            </button>
          )}
        </p>
      )}

      {meta.suggestions.length > 0 && <Suggestions items={meta.suggestions} onWebSearch={onWebSearch} />}

      <div className="flex items-center gap-[2px]">
        {version.count > 1 && (
          <div className="mr-1 flex items-center text-[12px] text-muted-foreground tabular-nums">
            <button type="button" className={btn} disabled={busy || version.index === 0} onClick={() => onVersion(-1)} aria-label={m.app.chat.actions.previousVersion}>
              <ChevronLeft size={15} />
            </button>
            <span>
              {version.index + 1} / {version.count}
            </span>
            <button
              type="button"
              className={btn}
              disabled={busy || version.index === version.count - 1}
              onClick={() => onVersion(1)}
              aria-label={m.app.chat.actions.nextVersion}
            >
              <ChevronRight size={15} />
            </button>
            {meta.model && <span className="ml-1 max-w-[160px] truncate">{meta.model}</span>}
          </div>
        )}
        <button type="button" onClick={() => copy(continued?.length ? joinedText([...continued.map((x) => (plain ? stripCitations(x.content) : x.content)), display]) : display)} aria-label={copied ? m.common.copied : m.common.copy} className={btn}>
          <Icon name={copied ? "chat-check" : "chat-copy"} size={copied ? 12 : 15} />
        </button>
        {!support && status !== "BLOCKED" && <FeedbackButtons message={message} />}
        {OPEN_AS_PAGE && status === "COMPLETE" && !support && <OpenAsPage message={message} className={btn} />}
        {!support && status !== "BLOCKED" && trTarget && (
          <TranslateButton target={trTarget} active={trOn} loading={trLoading} onClick={() => void toggleTranslation()} />
        )}
        {!support && status !== "BLOCKED" && (
          <ReadAloudButton
            id={message.id}
            className={btn}
            // What is on screen: the translation when it is shown, else the answer (both parts of a continued one).
            text={
              trOn && translation != null
                ? translation
                : joinedText([...(continued ?? []).map((x) => x.content), display])
            }
            lang={
              trOn && translation != null
                ? trTarget === "KM" ? "km" : "en"
                : meta.outputLanguage === "KM" && shown === message.content ? "km" : "en"
            }
          />
        )}
        {!support && status !== "BLOCKED" && (
          <motion.button
            type="button"
            aria-label={m.app.chat.actions.regenerate}
            whileTap={{ rotate: -90 }}
            className={btn}
            disabled={busy}
            onClick={onRegenerate}
          >
            <Icon name="chat-refresh" size={15} />
          </motion.button>
        )}
        {!support && status !== "BLOCKED" && models && models.list.length > 1 && (
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={m.app.chat.actions.answerWith}
              title={m.app.chat.actions.answerWith}
              disabled={busy}
              className="-ml-[4px] flex h-[30px] w-[18px] items-center justify-center rounded-[9px] text-icon transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
            >
              <ChevronDown size={13} aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="min-w-56">
              <DropdownMenuGroup>
                <DropdownMenuLabel>{m.app.chat.actions.modelsMenu}</DropdownMenuLabel>
                {models.list.map((p) => (
                  <DropdownMenuItem
                    key={p.id}
                    aria-label={format(m.app.chat.actions.answerWithModel, { model: p.name })}
                    onClick={() => models.onPick(p)}
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{p.name}</span>
                      <span className="truncate text-[11.5px] text-muted-foreground">{p.model}</span>
                    </span>
                    {p.model === meta.model && <Icon name="chat-check" size={11} />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <AnswerTrace message={message} showSpeed={showSpeed} askedIn={askedIn} />
        <RulesOffMark meta={meta} />
        {showSpeed && stats?.tokensPerSec != null && meta.model && (
          <span className="ml-2 text-[11.5px] text-placeholder tabular-nums">
            {t("app.chat.live.speed", { model: meta.model, tps: Math.round(stats.tokensPerSec) })}
          </span>
        )}
      </div>
      {followUps && followUps.items.length > 0 && !busy && (
        <motion.div
          role="group"
          aria-label={m.app.chat.actions.followUps.label}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.2 }}
          className="-mt-1 flex flex-wrap gap-1.5"
        >
          {followUps.items.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => followUps.onSend(f.phrase)}
              className="rounded-full border border-border px-3 py-[5px] text-[12.5px] font-medium text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground focus-visible:shadow-[0_0_0_3px_var(--brand-blue-soft)] focus-visible:outline-none"
            >
              {m.app.chat.actions.followUps[f.key]}
            </button>
          ))}
        </motion.div>
      )}
    </motion.div>
  );
}

/**
 * The longest run of a sentence that stays inside one Markdown text node (no markup, no citations): structured answers
 * often open a sentence with "**Label:**", so the leading run alone would be empty.
 */
function matchable(sentence: string) {
  const body = sentence
    .replace(/^\s*(?:[-*+]|\d+[.)]|#{1,6})\s+/, "")
    .replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, "\u0000")
    .trim();
  return body
    .split(/[\u0000*_`[\]#>|~]/)
    // Final punctuation goes: the shown text places a marker before it ("Play[1].").
    .map((x) => x.trim().replace(/[.!?។;:,]+$/, ""))
    .reduce((best, x) => (x.length > best.length ? x : best), "");
}

function Badge({ children, icon }: { children: React.ReactNode; icon?: string }) {
  return (
    <span className="flex items-center gap-[6px] text-[12.5px] font-medium text-subtle">
      {icon && <Icon name={icon} size={13} />}
      {children}
    </span>
  );
}

const SUGGESTION_HREF: Partial<Record<SuggestionDto["type"], (s: SuggestionDto) => string>> = {
  OPEN_IMAGE_TAB: () => "/image",
  START_LEARNING_PATH: () => "/learn",
  ASK_MY_DOCUMENTS: () => "/documents",
  UPLOAD_DOCUMENT: () => "/documents",
};

const WEB_SUGGESTIONS = new Set<SuggestionDto["type"]>(["TURN_ON_WEB_SEARCH", "VERIFY_WITH_WEB_SEARCH"]);

function Suggestions({ items, onWebSearch }: { items: SuggestionDto[]; onWebSearch?: (e: React.MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((s) => {
        const href = SUGGESTION_HREF[s.type]?.(s);
        const cls =
          "rounded-full border border-border px-3 py-[6px] text-[12.5px] font-medium text-foreground transition-colors hover:bg-accent";
        if (WEB_SUGGESTIONS.has(s.type)) {
          // Shown only while the Rules panel has web search off; it opens the panel there.
          if (!onWebSearch) return null;
          return (
            <button key={s.type} type="button" onClick={onWebSearch} className={cls}>
              {s.label}
            </button>
          );
        }
        return href ? (
          <Link key={s.type} href={href} className={cls}>
            {s.label}
          </Link>
        ) : (
          <span key={s.type} className={cn(cls, "cursor-default hover:bg-transparent")}>
            {s.label}
          </span>
        );
      })}
    </div>
  );
}

/** The answer while it streams: stage line, then the growing Markdown with a caret. */
export function StreamingReply({ text, stageLabel }: { text: string; stageLabel: string | null }) {
  return (
    <div className="flex w-full flex-col items-start gap-[10px]" aria-live="polite">
      {/* Before text: the stage line on top. Once text streams, a stage (e.g. checking) shows under it, so the text
          never shifts down. */}
      {!text && <StageLine label={stageLabel} />}
      {text && (
        <div className="w-full [&>div>*:last-child]:after:ml-[2px] [&>div>*:last-child]:after:inline-block [&>div>*:last-child]:after:h-[1em] [&>div>*:last-child]:after:w-[2px] [&>div>*:last-child]:after:animate-pulse [&>div>*:last-child]:after:bg-foreground/60 [&>div>*:last-child]:after:align-[-2px] [&>div>*:last-child]:after:content-['']">
          <Markdown text={text} />
        </div>
      )}
      {text && stageLabel && <StageLine label={stageLabel} />}
    </div>
  );
}

function StageLine({ label }: { label: string | null }) {
  return (
    <span className="flex items-center gap-2 text-[13px] text-subtle">
      <span className="size-[7px] animate-pulse rounded-full bg-foreground/50" />
      {label}
    </span>
  );
}
