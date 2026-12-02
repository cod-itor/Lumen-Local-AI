"use client";

import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Check, Minus, MousePointer2 } from "lucide-react";
import { Icon } from "@/components/icon";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { hasWebData, type WebProgress, type WebResult } from "@/lib/harness/webProgress";
import type { TurnUi } from "@/lib/harness/useHarnessTurn";
import { cn } from "@/lib/utils";
import { StreamingReply } from "./live-message";
import { DUR, EASE } from "@/lib/motion";

/**
 * The live web-search view (ticket "Live web-search view while the person waits"): an animated "browser" driven only
 * by the real `status.web` events — the search words, the results that will be read, one page at a time. Nothing is
 * invented: before data arrives it shows the empty bar and a waiting pointer. Titles and site names are untrusted web
 * text, rendered as plain text; no links, no favicons fetched from the sites.
 *
 * Pages are read in parallel on the server; the view plays them one at a time from a queue, catching up when it falls
 * behind. It never holds back the answer: the first answer text folds it away (fade + close, ≈ 0.3 s).
 */

const ROW = 30;
const VISIBLE = 5;
const LIST_TOP = 6;
/** No `web` data this long after SEARCHING / READING began: fall back to the plain status line (older server). */
const GRACE_MS = 1500;

/** What the chat shows for a running turn: the web view while a web turn searches and reads, else the status line + text. */
export function LiveReply({ ui, stageLabel }: { ui: TurnUi; stageLabel: string | null }) {
  const webStage = ui.stage === "SEARCHING" || ui.stage === "READING";
  const [grace, setGrace] = useState(true);
  useEffect(() => {
    if (!webStage) return;
    const id = window.setTimeout(() => setGrace(false), GRACE_MS);
    return () => window.clearTimeout(id);
  }, [webStage]);

  const answered = !!ui.text || !!ui.web?.answered;
  const panel = !answered && (hasWebData(ui.web) || (webStage && grace));

  return (
    <div className="flex w-full flex-col">
      <AnimatePresence initial={false}>
        {panel && (
          <motion.div
            key="web"
            // The fold: the panel fades while its height closes, so the answer below rises smoothly instead of jumping
            // up when the panel is removed. (Height on one fixed-size box; nothing large reflows.)
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0, height: "auto", marginBottom: 12, transition: { duration: DUR.base, ease: EASE } }}
            exit={{ opacity: 0, height: 0, marginBottom: 0, transition: { duration: DUR.slow, ease: EASE } }}
            className="w-full origin-top overflow-hidden"
          >
            <WebSearchView web={ui.web} />
          </motion.div>
        )}
      </AnimatePresence>
      {/* One status at a time: while the panel is up its own live text speaks for it; the stage line returns after. */}
      {!panel && <StreamingReply text={ui.text} stageLabel={stageLabel} />}
    </div>
  );
}

function subscribeVisibility(l: () => void) {
  document.addEventListener("visibilitychange", l);
  return () => document.removeEventListener("visibilitychange", l);
}

function subscribeMotion(l: () => void) {
  const q = window.matchMedia("(prefers-reduced-motion: reduce)");
  q.addEventListener("change", l);
  return () => q.removeEventListener("change", l);
}

/** "Reduce motion", read live from the media query (also when it changes while the panel is open). */
function usePrefersReducedMotion() {
  return useSyncExternalStore(subscribeMotion, () => window.matchMedia("(prefers-reduced-motion: reduce)").matches, () => false);
}

/** false while the tab is hidden: timers stop and repeating animations pause. */
function useTabVisible() {
  return useSyncExternalStore(subscribeVisibility, () => document.visibilityState !== "hidden", () => true);
}

type Phase = "point" | "open" | "done" | "rest";
type Step = { cursor: number; phase: Phase; since: number };

/** One step of the page queue: point at the row, open the page while it is read, show the result, go on. */
function advance(s: Step, w: WebProgress, t: number): Step {
  const idx = w.opened[s.cursor];
  if (idx === undefined) return s; // no page started yet
  if (s.since === 0) return { ...s, since: t };
  const el = t - s.since;
  const backlog = w.opened.length - 1 - s.cursor;
  const fast = backlog >= 2; // behind: play faster to catch up
  const final = w.pages[idx] && w.pages[idx].state !== "OPENING";
  switch (s.phase) {
    case "point":
      return el >= (fast ? 200 : 450) ? { cursor: s.cursor, phase: "open", since: t } : s;
    case "open":
      // A page that takes long while others are done is left reading in the list, and the view moves on.
      return (final && el >= (fast ? 350 : 1000)) || (backlog > 0 && el >= 2600)
        ? { cursor: s.cursor, phase: "done", since: t }
        : s;
    case "done":
      if (backlog > 0 && el >= (fast ? 150 : 450)) return { cursor: s.cursor + 1, phase: "point", since: t };
      return el >= 800 ? { cursor: s.cursor, phase: "rest", since: t } : s;
    case "rest":
      return backlog > 0 ? { cursor: s.cursor + 1, phase: "point", since: t } : s;
  }
}

function usePlayer(web: WebProgress | null, run: boolean) {
  const ref = useRef(web);
  useEffect(() => {
    ref.current = web;
  }, [web]);
  const [typed, setTyped] = useState(0);
  const [step, setStep] = useState<Step>({ cursor: 0, phase: "point", since: 0 });
  useEffect(() => {
    if (!run) return;
    const id = window.setInterval(() => {
      const w = ref.current;
      if (!w) return;
      const t = performance.now();
      const len = w.query?.length ?? 0;
      setTyped((n) => (n < len ? Math.min(len, n + 2) : n));
      setStep((s) => advance(s, w, t));
    }, 60);
    return () => window.clearInterval(id);
  }, [run]);
  return { typed, step };
}

/** The results to list: the search results, or (when none came) the pages that reported themselves. */
function rowsOf(w: WebProgress | null): WebResult[] {
  if (!w) return [];
  if (w.results.length) return w.results;
  const keys = Object.keys(w.pages).map(Number);
  if (!keys.length) return [];
  return Array.from({ length: Math.max(...keys) + 1 }, (_, i) => w.pages[i] ?? { title: "", domain: "" });
}

export function WebSearchView({ web }: { web: WebProgress | null }) {
  const m = useMessages().app.chat.live.web;
  const reduce = usePrefersReducedMotion();
  const visible = useTabVisible();
  const animate = visible && !reduce;
  const { typed, step } = usePlayer(web, animate);

  const rows = rowsOf(web);
  const query = web?.query ?? "";
  const opened = web?.opened ?? [];
  const total = Math.max(web?.total ?? 0, rows.length);
  // Reduced motion: no queue, the list simply shows each row's live state.
  const cursor = reduce ? opened.length - 1 : Math.min(step.cursor, opened.length - 1);
  const current = cursor >= 0 ? opened[cursor] : undefined;
  const page = current !== undefined ? web?.pages[current] : undefined;
  const pageTitle = page ? page.title || rows[current!]?.title || page.domain : "";
  const n = cursor + 1;

  const live =
    current !== undefined && total > 0
      ? format(m.readingPage, { n, total, title: pageTitle })
      : query
        ? format(m.searchingFor, { query })
        : m.searching;
  const footer = current !== undefined && total > 0 ? format(m.reading, { n, total }) : m.searching;

  const focusRow = current ?? 0;
  const offset = Math.max(0, Math.min(focusRow - 2, rows.length - VISIBLE));
  const pointerY = LIST_TOP + (focusRow - offset) * ROW + ROW / 2 - 6;
  const cardOpen = !reduce && current !== undefined && (step.phase === "open" || step.phase === "done");
  const shownQuery = animate ? query.slice(0, typed) : query;

  return (
    <div className="w-full">
      <p role="status" aria-live="polite" className="sr-only">
        {live}
      </p>
      <div
        aria-hidden
        className="flex h-[244px] w-full max-w-[560px] flex-col overflow-hidden rounded-[18px] border border-border bg-surface-muted/50"
      >
        {/* Browser chrome + search bar */}
        <div className="flex h-[46px] shrink-0 items-center gap-2 border-b border-border px-3">
          <span className="flex shrink-0 gap-[5px]">
            <span className="size-[7px] rounded-full bg-foreground/15" />
            <span className="size-[7px] rounded-full bg-foreground/15" />
            <span className="size-[7px] rounded-full bg-foreground/15" />
          </span>
          <span className="flex h-[28px] min-w-0 flex-1 items-center gap-2 rounded-full bg-surface px-3 text-[12.5px] text-foreground">
            <Icon name="globe" size={13} />
            <span className="min-w-0 truncate">{shownQuery}</span>
            <motion.span
              className="-ml-1.5 h-[14px] w-[1.5px] shrink-0 bg-foreground/60"
              animate={animate && !cardOpen ? { opacity: [1, 0, 1] } : { opacity: shownQuery.length < query.length || !query ? 1 : 0 }}
              transition={animate ? { duration: 1, repeat: Infinity } : { duration: 0 }}
            />
          </span>
        </div>

        {/* Results, the open page, the pointer */}
        <div className="relative min-h-0 flex-1 overflow-hidden">
          {rows.length === 0 ? (
            <div className="flex h-full items-center justify-center px-4 text-[12.5px] text-foreground/70">
              <span className="min-w-0 truncate">{query ? format(m.searchingFor, { query }) : m.searching}</span>
            </div>
          ) : (
            <motion.ul
              className="absolute inset-x-0 top-0 px-3"
              style={{ paddingTop: LIST_TOP }}
              // While a page is open over the list the rows step back, so their text never mixes with the card's.
              animate={{ y: -offset * ROW, opacity: cardOpen ? 0 : 1 }}
              transition={{ duration: reduce ? 0 : DUR.slow, ease: EASE, opacity: { duration: DUR.fast } }}
            >
              {rows.map((r, i) => {
                const state = web?.pages[i]?.state;
                return (
                  <motion.li
                    key={i}
                    initial={reduce ? false : { opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: DUR.base, delay: reduce ? 0 : Math.min(i, 7) * 0.05 }}
                    className={cn(
                      "flex items-center gap-2 rounded-[10px] px-2 text-[12.5px]",
                      i === current && !cardOpen && "bg-foreground/[0.05]",
                    )}
                    style={{ height: ROW }}
                  >
                    <Initial domain={r.domain} />
                    <span className="w-[30%] shrink-0 truncate text-foreground/70 max-sm:hidden">{r.domain}</span>
                    <span className={cn("min-w-0 flex-1 truncate", state === "SKIPPED" ? "text-foreground/70 line-through" : "text-foreground")}>
                      {r.title || r.domain}
                    </span>
                    <RowState state={state} labels={m} reduce={reduce} />
                  </motion.li>
                );
              })}
            </motion.ul>
          )}

          <AnimatePresence mode="wait">
            {cardOpen && page && (
              <motion.div
                key={current}
                initial={{ opacity: 0, y: 10, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: DUR.base, ease: EASE }}
                className="absolute inset-x-3 top-[6px] bottom-[6px] flex flex-col gap-2.5 overflow-hidden rounded-[14px] border border-border bg-surface p-3.5"
              >
                <div className="flex min-w-0 shrink-0 items-center gap-2">
                  <Initial domain={page.domain} />
                  <span className="min-w-0 truncate text-[12px] text-foreground/70">{page.domain}</span>
                  <span className="ml-auto shrink-0">
                    <RowState state={page.state} labels={m} reduce={false} />
                  </span>
                </div>
                {/* The title never shrinks (it was squeezed to half a line); the decorative bars below take the cut. */}
                <p className="line-clamp-2 shrink-0 text-[13.5px] leading-[18px] font-medium text-foreground">{pageTitle}</p>
                <div className="relative mt-1 flex min-h-0 flex-1 flex-col gap-[9px] overflow-hidden">
                  {[92, 100, 84, 96, 70].map((w, k) => (
                    <span key={k} className="h-[7px] shrink-0 rounded-full bg-foreground/[0.08]" style={{ width: `${w}%` }} />
                  ))}
                  {page.state === "OPENING" && animate && (
                    <motion.span
                      className="absolute inset-x-0 top-0 h-[18px] rounded-[6px] bg-brand-blue-soft"
                      initial={{ y: -4, opacity: 0.9 }}
                      animate={{ y: [-4, 66, -4] }}
                      transition={{ duration: 2.2, repeat: Infinity, ease: "easeInOut" }}
                    />
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {!reduce && (
            <motion.span
              className="pointer-events-none absolute left-[64%] top-0 text-foreground"
              initial={false}
              animate={
                rows.length === 0
                  ? { y: 40, opacity: visible ? [0.35, 1, 0.35] : 0.7, scale: 1 }
                  : cardOpen
                    ? { y: pointerY, opacity: 0, scale: 0.85 }
                    : { y: pointerY, opacity: 1, scale: 1 }
              }
              transition={
                rows.length === 0
                  ? { opacity: { duration: 1.4, repeat: visible ? Infinity : 0 }, y: { duration: DUR.slow, ease: EASE } }
                  : { duration: DUR.slow, ease: EASE }
              }
            >
              {/* The "click" on each row plays once: keyed by the row, after the pointer has arrived. */}
              <motion.span
                key={rows.length ? focusRow : "wait"}
                className="block"
                initial={false}
                animate={rows.length && current !== undefined ? { scale: [1, 0.85, 1] } : { scale: 1 }}
                transition={{ duration: DUR.slow, delay: DUR.slow, ease: "easeInOut" }}
              >
                <MousePointer2 size={16} fill="currentColor" strokeWidth={1.2} className="drop-shadow-sm" />
              </motion.span>
            </motion.span>
          )}
        </div>

        <div className="flex h-[30px] shrink-0 items-center border-t border-border px-4 text-[11.5px] font-medium text-foreground/70 tabular-nums">
          {footer}
        </div>
      </div>
    </div>
  );
}

/** A plain letter for the site (nothing is fetched from it). */
export function Initial({ domain }: { domain: string }) {
  return (
    <span className="flex size-[18px] shrink-0 items-center justify-center rounded-[6px] bg-foreground/10 text-[10px] font-semibold text-foreground/70 uppercase">
      {domain.charAt(0) || "·"}
    </span>
  );
}

type Labels = ReturnType<typeof useMessages>["app"]["chat"]["live"]["web"];

function RowState({ state, labels, reduce }: { state?: string; labels: Labels; reduce: boolean }) {
  if (state === "READ")
    return (
      <span className="flex shrink-0 items-center gap-1 text-[11px] text-success-foreground">
        <Check size={13} strokeWidth={2.4} />
        {reduce && <span className="text-foreground/70">{labels.read}</span>}
      </span>
    );
  if (state === "SKIPPED")
    return (
      <span className="flex shrink-0 items-center gap-1 text-[11px] text-foreground/70">
        <Minus size={13} />
        {reduce && labels.skipped}
      </span>
    );
  if (state === "OPENING") return <span className="shrink-0 text-[11px] text-foreground/70">{labels.opening}</span>;
  return null;
}
