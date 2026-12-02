"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Check, ExternalLink, Globe, Quote } from "lucide-react";
import { forwardRef, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icon";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { recentDate } from "@/lib/citations";
import { formatReferences, type ReferenceStyle } from "@/lib/citations-export";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { WebResult } from "@/lib/harness/webProgress";
import { DUR, EASE } from "@/lib/motion";
import { cn } from "@/lib/utils";
import type { GroundingLevel, SourceDto } from "@/types/api";
import { Initial } from "./web-search-view";
import { sourceHref } from "@/lib/source-url";

/**
 * Sources of a general-chat answer (owner: "show the resources on the side … for each question and answer the user is
 * looking at"). Under the answer: one quiet hint. In the side panel: one card that follows the answer in view.
 * The Documents tab does not use this; there the citations stay inline.
 */

/** Web sources a card can link to (http(s) only). */
export function webSourcesOf(sources: SourceDto[]): SourceDto[] {
  return sources.filter((s) => s.kind === "WEB" && !!s.url && /^https?:\/\//i.test(s.url));
}

// The engine's own host is never shown for a redirect source (lib/source-url).
const domainOf = (s: SourceDto) => (s.siteName || safeHost(sourceHref(s.url) ?? undefined) || s.title).replace(/^www\./, "");

function safeHost(url?: string) {
  try {
    return url ? new URL(url).hostname : "";
  } catch {
    return "";
  }
}

/** Under an answer: up to four site letters, "5 sources", a check when it was checked against them. */
export function SourcesHint({
  sources,
  checked,
  onOpen,
  controls,
}: {
  sources: SourceDto[];
  checked: boolean;
  onOpen: () => void;
  /** id of the sources card (aria-controls). */
  controls?: string;
}) {
  const m = useMessages().app.chat;
  const count = sources.length === 1 ? m.sources.countOne : format(m.sources.count, { count: sources.length });
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-controls={controls}
      aria-label={`${m.sources.show}: ${count}${checked ? `, ${m.live.grounding.GROUNDED}` : ""}`}
      className="-ml-1 flex items-center gap-2 rounded-full px-1.5 py-1 text-[12px] font-medium text-subtle transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2"
    >
      <span className="flex -space-x-1" aria-hidden>
        {sources.slice(0, 4).map((s) => (
          <span key={s.n} className="rounded-[7px] ring-2 ring-background">
            <Initial domain={domainOf(s)} />
          </span>
        ))}
      </span>
      <span>{count}</span>
      {checked && <Check size={13} strokeWidth={2.4} className="text-success-foreground" aria-hidden />}
    </button>
  );
}

/** What the card shows for one answer (or for the turn that is running). */
export type SourcesEntry = {
  /** Message id, or "live" for the running turn. */
  key: string;
  question: string;
  sources: SourceDto[];
  level: GroundingLevel | null;
  /** The running turn: the results found so far (before the saved sources exist). */
  live?: { results: WebResult[] } | null;
  /** When the answer was written: the "accessed" date of copied references. */
  accessed?: string;
};

/** Body of the side card. `focusRef`: the region gets focus when the person opens it (that is when it is read out). */
export const SourcesCard = forwardRef<
  HTMLElement,
  { entry: SourcesEntry | null; id: string; onClose?: () => void; onHover?: (n: number | null) => void; stageLabel?: string | null }
>(function SourcesCard({ entry, id, onClose, onHover, stageLabel }, ref) {
  const m = useMessages().app.chat;
  const reduce = useReducedMotion();
  // The card hugs its content: the body's height follows what it shows (0, 1 or 8 sources) and animates between
  // answers; past the panel's maximum the list scrolls inside.
  const contentRef = useRef<HTMLDivElement>(null);
  const [bodyH, setBodyH] = useState<number | null>(null);
  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBodyH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <section
      ref={ref}
      id={id}
      tabIndex={-1}
      aria-label={m.sources.region}
      className="flex min-h-0 flex-col outline-none"
    >
      <div className="flex shrink-0 items-center gap-2 px-[18px] pt-[14px] pb-1.5">
        <h2 className="text-[15px] font-semibold text-foreground">{m.sources.title}</h2>
        <div className="flex-1" />
        {entry && entry.sources.length > 0 && !entry.live && <CopyReferences entry={entry} />}
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label={m.sources.close}
            className="-mr-1 flex size-[30px] items-center justify-center rounded-[15px] text-icon transition-colors hover:bg-accent hover:text-foreground"
          >
            <Icon name="chat-x" size={16} />
          </button>
        )}
      </div>
      <motion.div
        className="min-h-0 shrink overflow-hidden"
        initial={false}
        animate={{ height: bodyH ?? "auto" }}
        transition={{ duration: reduce ? 0 : DUR.base, ease: EASE }}
      >
        <div className="h-full overflow-y-auto [scrollbar-width:thin]">
      {/* One grid cell: the old and the new answer cross-fade in place (no layout jump). */}
      <div ref={contentRef} className="grid px-[18px] pb-[16px]">
        <AnimatePresence initial={false}>
          <motion.div
            key={entry?.key ?? "none"}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { duration: reduce ? 0 : DUR.base, ease: EASE } }}
            exit={{ opacity: 0, transition: { duration: reduce ? 0 : DUR.fast, ease: EASE } }}
            className="col-start-1 row-start-1 flex min-w-0 flex-col gap-3"
          >
            <CardBody entry={entry} onHover={onHover} stageLabel={stageLabel ?? null} />
          </motion.div>
        </AnimatePresence>
      </div>
        </div>
      </motion.div>
    </section>
  );
});

const STYLES: { style: ReferenceStyle; label: string }[] = [
  { style: "APA", label: "APA" },
  { style: "MLA", label: "MLA" },
  { style: "BIBTEX", label: "BibTeX" },
];

/** "Copy references": the answer's cited sources as an APA, MLA or BibTeX list (sources carry no author: check them). */
function CopyReferences({ entry }: { entry: SourcesEntry }) {
  const m = useMessages().app.chat.sources;
  const [copied, setCopied] = useState(false);
  const copy = (style: ReferenceStyle) => {
    const text = formatReferences(entry.sources, style, entry.accessed ?? new Date());
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      })
      .catch(() => undefined);
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={m.copyReferences}
          title={m.copyReferences}
          className="flex size-[30px] items-center justify-center rounded-[15px] text-icon transition-colors hover:bg-accent hover:text-foreground"
        >
          {copied ? <Check size={15} strokeWidth={2.4} aria-hidden /> : <Quote size={15} aria-hidden />}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="leading-[16px] font-normal">{m.checkReferences}</DropdownMenuLabel>
            {STYLES.map(({ style, label }) => (
              <DropdownMenuItem key={style} onClick={() => copy(style)}>
                {format(m.referencesAs, { style: label })}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <span role="status" className="sr-only">
        {copied ? m.referencesCopied : ""}
      </span>
    </>
  );
}

function CardBody({ entry, onHover, stageLabel }: { entry: SourcesEntry | null; onHover?: (n: number | null) => void; stageLabel: string | null }) {
  const m = useMessages().app.chat;
  if (!entry) return <p className="pt-1 text-[13px] leading-[19px] text-muted-foreground">{m.sources.empty}</p>;
  const level = entry.level;
  const warn = level === "PARTIAL" || level === "UNGROUNDED";
  const results = entry.live?.results ?? [];
  return (
    <>
      <p className="truncate text-[12.5px] text-muted-foreground" title={entry.question}>
        {format(m.sources.forQuestion, { question: entry.question })}
      </p>

      {entry.sources.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {entry.sources.map((s) => {
            const date = recentDate(s.publishedAt);
            const href = sourceHref(s.url);
            const body = (
              <>
                <span className="mt-[1px]">
                  <Initial domain={domainOf(s)} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-[2px]">
                  <span className="line-clamp-2 text-[13px] leading-[18px] font-medium text-foreground">{s.title || domainOf(s)}</span>
                  <span className="truncate text-[11.5px] text-muted-foreground">
                    {domainOf(s)}
                    {date && ` · ${date}`}
                  </span>
                  {!href && <span className="text-[11.5px] text-subtle">{m.sources.linkNotSaved}</span>}
                </span>
              </>
            );
            return (
              <li key={s.n}>
                {href ? (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    onMouseEnter={() => onHover?.(s.n)}
                    onMouseLeave={() => onHover?.(null)}
                    onFocus={() => onHover?.(s.n)}
                    onBlur={() => onHover?.(null)}
                    className="group flex gap-2.5 rounded-[12px] px-2 py-2 transition-colors hover:bg-accent focus-visible:bg-accent"
                  >
                    {body}
                    <ExternalLink size={12} aria-hidden className="mt-[3px] shrink-0 text-subtle opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
                    <span className="sr-only">({m.sources.newTab})</span>
                  </a>
                ) : (
                  // An engine redirect (older answers): plain text, never a link (lib/source-url).
                  <div
                    onMouseEnter={() => onHover?.(s.n)}
                    onMouseLeave={() => onHover?.(null)}
                    className="flex gap-2.5 rounded-[12px] px-2 py-2"
                  >
                    {body}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : entry.live ? (
        <div className="flex flex-col gap-2">
          <span className="flex items-center gap-2 text-[12.5px] text-subtle">
            <span className="size-[7px] animate-pulse rounded-full bg-foreground/50" aria-hidden />
            {stageLabel ?? m.live.web.searching}
          </span>
          {results.length > 0 && (
            <>
              <span className="text-[11.5px] font-medium text-subtle">{m.sources.found}</span>
              <ul className="flex flex-col gap-1">
                {results.map((r, i) => (
                  <li key={i} className="flex items-center gap-2.5 px-2 py-1.5">
                    <Initial domain={r.domain} />
                    <span className="min-w-0 flex-1 truncate text-[12.5px] text-foreground/80">{r.title || r.domain}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : (
        <p className="flex items-center gap-2 pt-1 text-[13px] text-muted-foreground">
          <Globe size={14} aria-hidden className="shrink-0 text-subtle" />
          {m.sources.none}
        </p>
      )}

      {entry.sources.length > 0 && level === "GROUNDED" && (
        <p className="flex items-center gap-1.5 px-2 text-[12px] text-subtle">
          <Check size={13} strokeWidth={2.4} className="text-success-foreground" aria-hidden />
          {m.live.grounding.GROUNDED}
        </p>
      )}
      {entry.sources.length > 0 && warn && (
        <p className={cn("flex items-center gap-1.5 px-2 text-[12px] font-medium text-orange-foreground")}>
          <span className={cn("size-[7px] rounded-full", level === "PARTIAL" ? "bg-brand-orange" : "bg-destructive")} aria-hidden />
          {m.live.grounding[level]}
        </p>
      )}
    </>
  );
}
