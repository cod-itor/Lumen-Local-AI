"use client";

import { animate, AnimatePresence, motion, useMotionValue, useTransform } from "motion/react";
import { ChevronRight, Globe, Lock, ShieldCheck, X } from "lucide-react";
import { useEffect, useMemo, type ReactNode } from "react";
import { Icon } from "@/components/icon";
import { cn } from "@/lib/utils";
import type { LandingPreview, LandingShowcase, LandingSource, ShowcaseScene } from "@/types/landing";
import { EASE } from "./motion";
import { graphemes, useReducedAfterHydration } from "./typewriter";

/** Scaled-down glass (Figma app preview is the app at 0.8×). */
export const miniGlass =
  "border-[0.96px] border-border-glass bg-[linear-gradient(170deg,var(--glass-from),var(--glass-to)_83%)] shadow-soft backdrop-blur-[var(--mini-glass-blur,calc(var(--glass-blur)*0.8))]";

const faviconTone: Record<LandingSource["tone"], string> = {
  muted: "bg-muted-foreground",
  teal: "bg-teal",
  yellow: "bg-yellow",
  blue: "bg-brand-blue-strong",
};

const MS_PER_CHAR = 22;
/** Shared opening of every scene: type → click send → user bubble + thinking. Kept quick. */
const SEND_MS = 650;
const THINK_MS = 850;
/** Then each scene reveals its answer in a few beats (ms per beat). */
const BEATS: Record<ShowcaseScene["id"], number[]> = {
  chat: [2400, 2000, 1800],
  docs: [1700, 2000, 1700, 1800],
  // Rules: answer · pointer travels to the shield, the panel opens · pointer travels to a switch, it flips off.
  rules: [1900, 2300, 2300],
  learn: [1700, 1900, 1500],
};
/** Rules scene: when the pointer's click lands after it starts travelling (matches its "travel" move). */
const CLICK_LANDS = 1.35;
/** Streaming speed of answer text (ms per word/segment). */
const MS_PER_WORD = 34;

/**
 * Durations (ms) of each step of a scene. Steps: 0 type, 1 send, 2 think,
 * 3… answer beats; reaching `length` means the scene has finished.
 */
export function sceneDurations(scene: ShowcaseScene): number[] {
  return [graphemes(scene.prompt).length * MS_PER_CHAR + 350, SEND_MS, THINK_MS, ...BEATS[scene.id]];
}

/** Words, so streamed text reveals like a model writing (Khmer too). */
function words(text: string): string[] {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const seg = new Intl.Segmenter(undefined, { granularity: "word" });
    return Array.from(seg.segment(text), (x) => x.segment);
  }
  return text.split(/(\s+)/);
}

/** Answer text streaming in word by word, like a real model response. */
function Stream({ text, delay = 0, perWord = MS_PER_WORD }: { text: string; delay?: number; perWord?: number }) {
  const parts = useMemo(() => words(text), [text]);
  const count = useMotionValue(0);
  const out = useTransform(count, (c) => parts.slice(0, Math.ceil(c)).join(""));
  // The rest stays in the layout (invisible) so the text block has its final
  // size from the start, and the camera can frame the whole answer.
  const rest = useTransform(count, (c) => parts.slice(Math.ceil(c)).join(""));
  useEffect(() => {
    const a = animate(count, parts.length, {
      duration: (parts.length * perWord) / 1000,
      delay: delay / 1000,
      ease: "linear",
    });
    return () => a.stop();
  }, [count, parts, perWord, delay]);
  return (
    <>
      <motion.span>{out}</motion.span>
      <motion.span aria-hidden className="invisible">
        {rest}
      </motion.span>
    </>
  );
}

/** Text typed in with a motion value (no React re-render per character). */
function Typed({ text, perChar = MS_PER_CHAR }: { text: string; perChar?: number }) {
  const parts = useMemo(() => graphemes(text), [text]);
  const count = useMotionValue(0);
  const out = useTransform(count, (c) => parts.slice(0, Math.round(c)).join(""));
  useEffect(() => {
    const a = animate(count, parts.length, { duration: (parts.length * perChar) / 1000, ease: "linear" });
    return () => a.stop();
  }, [count, parts, perChar]);
  return <motion.span>{out}</motion.span>;
}

/** Fade-rise for each block of the answer as it "streams" in. */
function Beat({
  show,
  children,
  className,
  delay = 0,
  focus,
}: {
  show: boolean;
  children: ReactNode;
  className?: string;
  delay?: number;
  /** Camera target name (see FOCUS in showcase.tsx). */
  focus?: string;
}) {
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.32, ease: EASE, delay }}
          className={className}
          data-focus={focus}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Side panel inside the window (sources, document viewer, rules), the size of the app's 440 px sheet at 0.8×. */
const sidePanel = cn(miniGlass, "absolute top-[8px] left-[528px] flex h-[528px] w-[352px] flex-col overflow-hidden rounded-[18px]");

export function SceneView({
  scene,
  preview,
  showcase,
  step,
}: {
  scene: ShowcaseScene;
  preview: LandingPreview;
  showcase: LandingShowcase;
  step: number;
}) {
  const reduce = useReducedAfterHydration();
  // Beats of the answer: -1 while still sending/thinking.
  const beat = step - 3;
  const docs = scene.id === "docs";
  const rules = scene.id === "rules";
  // Every scene but the learning path opens a side panel, so its conversation sits on the left.
  const narrow = scene.id !== "learn";

  return (
    <>
      <div className="absolute top-16 left-[243.2px] h-[545.28px] w-[896px] overflow-hidden">
        <div
          data-focus="column"
          className={cn("absolute top-[9.6px] flex flex-col gap-[16px]", narrow ? "left-6 w-[480px]" : "left-40 w-[576px]")}
        >
          <Beat show={step >= 2} className="flex justify-end" focus="thread">
            <div className="max-w-[440px] rounded-[17.6px] bg-secondary px-[14.4px] py-[8.8px] text-[12px] leading-[17.6px] text-foreground">
              {scene.prompt}
            </div>
          </Beat>

          <AnimatePresence initial={false}>
            {step === 2 && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, transition: { duration: 0.1 } }}
                className="flex items-center gap-2 text-subtle"
              >
                <span className="flex gap-[3px]">
                  {[0, 1, 2].map((i) => (
                    <motion.span
                      key={i}
                      className="size-[5px] rounded-full bg-current"
                      animate={{ opacity: [0.25, 1, 0.25] }}
                      transition={{ duration: 0.8, repeat: Infinity, delay: i * 0.15 }}
                    />
                  ))}
                </span>
                <span className="text-[10.4px]">{showcase.thinking}</span>
              </motion.div>
            )}
          </AnimatePresence>

          {scene.id === "chat" && <ChatAnswer p={preview} beat={beat} />}
          {scene.id === "learn" && <LearnAnswer s={showcase} beat={beat} />}
          {rules && <RulesAnswer s={showcase} beat={beat} />}
          {docs && <DocsAnswer s={showcase} beat={beat} />}
        </div>
        {scene.id === "chat" && <SourcesPanel p={preview} beat={beat} />}
        {docs && <DocViewer s={showcase} beat={beat} />}
        {rules && <RulesPanelMini s={showcase} beat={beat} />}
      </div>

      <Composer
        p={preview}
        prompt={scene.prompt}
        step={step}
        reduce={reduce}
        chip={docs ? { icon: "doc-book-sm", label: showcase.docs.usingLabel } : null}
        shieldOpen={rules && beat >= 1}
        rulesOff={rules && beat >= 2}
      />
    </>
  );
}

function Composer({
  p,
  prompt,
  step,
  reduce,
  chip,
  shieldOpen,
  rulesOff,
}: {
  p: LandingPreview;
  prompt: string;
  step: number;
  reduce: boolean;
  chip: { icon: string; label: string } | null;
  /** The rules panel is open (the pointer clicked the shield). */
  shieldOpen: boolean;
  /** A rule is off: the shield shows its orange dot, like the app's. */
  rulesOff: boolean;
}) {
  return (
    <>
      <div
        className={cn(
          miniGlass,
          "absolute top-[618.88px] left-[395.2px] flex w-[592px] flex-col gap-2 rounded-[22.4px] py-[11.2px] pr-[9.6px] pl-[12.8px]",
        )}
        data-focus="composer"
      >
        <span className="h-[15px] truncate text-[12.4px] leading-[15px] whitespace-nowrap text-foreground">
          {step >= 2 ? (
            <span className="text-subtle">{p.composerPlaceholder}</span>
          ) : step === 1 || reduce ? (
            prompt
          ) : (
            <>
              <Typed text={prompt} />
              <motion.span
                aria-hidden
                className="ml-px inline-block h-[1em] w-[1.6px] translate-y-[0.12em] rounded-full bg-brand-blue-strong"
                animate={{ opacity: [1, 1, 0, 0] }}
                transition={{ duration: 0.9, repeat: Infinity, times: [0, 0.5, 0.5, 1] }}
              />
            </>
          )}
        </span>
        <div className="flex items-center gap-[4.8px]">
          <span className="flex size-[27.2px] items-center justify-center text-icon">
            <Icon name="plus" size={14.4} />
          </span>
          <motion.span
            data-focus="r-shield"
            title={p.rulesButton}
            className={cn(
              "relative flex size-[27.2px] items-center justify-center rounded-full text-icon transition-colors duration-300",
              shieldOpen && "bg-foreground/8 text-foreground",
            )}
            animate={shieldOpen && !reduce ? { scale: [1, 1, 0.84, 1.06, 1] } : { scale: 1 }}
            transition={{ duration: 0.5, times: [0, 0.6, 0.75, 0.9, 1], delay: shieldOpen ? CLICK_LANDS - 0.3 : 0 }}
          >
            <ShieldCheck aria-hidden className="size-[14.4px]" strokeWidth={1.8} />
            <AnimatePresence initial={false}>
              {rulesOff && (
                <motion.span
                  aria-hidden
                  initial={{ opacity: 0, scale: 0.4 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ duration: 0.25, delay: CLICK_LANDS + 0.15 }}
                  className="absolute top-[3px] right-[3px] size-[6.4px] rounded-full bg-orange-foreground ring-[1.6px] ring-card dark:bg-brand-orange"
                />
              )}
            </AnimatePresence>
          </motion.span>
          {chip && (
            <span className="bg-primary-fill flex items-center gap-[4.8px] rounded-full px-[9.6px] py-[5.6px] text-[10px] font-medium">
              <Icon name={chip.icon} size={11.2} />
              {chip.label}
            </span>
          )}
          <span className="flex-1" />
          <span className="flex size-[27.2px] items-center justify-center text-icon">
            <Icon name="mic" size={13.6} />
          </span>
          <motion.span
            data-focus="send"
            className="bg-primary-fill relative flex size-[28.8px] items-center justify-center rounded-full"
            animate={step === 1 ? { scale: [1, 0.82, 1.08, 1] } : { scale: 1 }}
            transition={{ duration: 0.26 }}
          >
            {step === 1 && (
              <motion.span
                aria-hidden
                className="absolute inset-0 rounded-full ring-2 ring-brand-blue"
                initial={{ opacity: 0.8, scale: 1 }}
                animate={{ opacity: 0, scale: 1.8 }}
                transition={{ duration: 0.4 }}
              />
            )}
            <Icon name="up" size={13.6} />
          </motion.span>
        </div>
      </div>
      <p className="absolute top-[700px] left-[395.2px] w-[592px] text-center text-[9.2px] text-subtle">{p.disclaimer}</p>
    </>
  );
}

/* ── Chat: live web search, then the answer with its sources ──────────── */

/** Inline citation number, like the app's `[n]` chips. */
function Cite({ n }: { n: number }) {
  return (
    <span className="ml-[2px] inline-flex h-[14px] min-w-[14px] translate-y-[-1px] items-center justify-center rounded-full bg-foreground/8 px-[4px] align-middle text-[8.4px] leading-none font-semibold text-muted-foreground">
      {n}
    </span>
  );
}

function Favicon({ site, tone }: { site: string; tone: LandingSource["tone"] }) {
  return (
    <span
      className={cn(
        "flex size-[14px] shrink-0 items-center justify-center rounded-full text-[7px] font-bold text-white uppercase",
        faviconTone[tone],
      )}
    >
      {site.replace(/^en\./, "")[0]}
    </span>
  );
}

const RESULT_TONES: LandingSource["tone"][] = ["muted", "teal", "yellow", "muted", "blue"];

/**
 * The app's live search view, made small: the query, then each result as it is read or skipped. It folds into one
 * line ("Searched 4 sites") when the answer starts, as in the app.
 */
function SearchView({ m, open }: { m: LandingPreview["message"]; open: boolean }) {
  const s = m.search;
  return (
    <div data-focus="c-search" className="w-full">
      <AnimatePresence initial={false} mode="wait">
        {open ? (
          <motion.div
            key="browser"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6, transition: { duration: 0.2 } }}
            transition={{ duration: 0.3, ease: EASE }}
            className={cn(miniGlass, "flex w-full flex-col overflow-hidden rounded-[14px]")}
          >
            <div className="flex items-center gap-[6px] border-b-[0.8px] border-foreground/8 px-[11px] py-[8px] text-muted-foreground">
              <Globe aria-hidden className="size-[11.2px] shrink-0" strokeWidth={2} />
              <span className="truncate text-[10.4px]">{s.label.replace("{query}", s.query)}</span>
            </div>
            <ul className="flex flex-col px-[6px] py-[5px]">
              {s.results.map((r, i) => (
                <motion.li
                  key={r.site + r.title}
                  initial={{ opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.25, ease: EASE, delay: 0.15 + i * 0.3 }}
                  className="flex items-center gap-[7px] rounded-[8px] px-[5px] py-[5px]"
                >
                  <Favicon site={r.site} tone={RESULT_TONES[i % RESULT_TONES.length]} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[10.4px] font-medium text-foreground">{r.title}</span>
                    <span className="truncate text-[8.8px] text-subtle">{r.site}</span>
                  </span>
                  <motion.span
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.2, delay: 0.45 + i * 0.3 }}
                    className={cn(
                      "shrink-0 rounded-full px-[7px] py-[2px] text-[8.8px] font-medium",
                      r.read ? "bg-success/14 text-success-foreground" : "bg-foreground/7 text-muted-foreground",
                    )}
                  >
                    {r.read ? s.read : s.skipped}
                  </motion.span>
                </motion.li>
              ))}
            </ul>
          </motion.div>
        ) : (
          <motion.div
            key="trace"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.25 }}
            className="flex items-center gap-[4.8px] text-subtle"
          >
            <Globe aria-hidden className="size-[11.2px]" strokeWidth={2} />
            <span className="text-[10.4px]">{m.searchTrace}</span>
            <ChevronRight aria-hidden className="size-[10px]" />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function ChatAnswer({ p, beat }: { p: LandingPreview; beat: number }) {
  const m = p.message;
  return (
    <div className="flex flex-col items-start gap-[11.2px] text-foreground">
      {beat >= 0 && <SearchView m={m} open={beat === 0} />}
      <Beat show={beat >= 1} className="flex flex-col gap-[11.2px]" focus="c-intro">
        <p className="text-[12.4px] leading-[20.8px]">
          <Stream text={m.intro.text} delay={250} />
          <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 1.2 }}>
            <Cite n={m.intro.cite} />
          </motion.span>
        </p>
      </Beat>
      {beat >= 2 && (
        <ul data-focus="c-bullets" className="list-disc pl-[18.6px] text-[12.4px] leading-[20.8px]">
          {m.bullets.map((b, i) => (
            <motion.li
              key={b.title}
              initial={{ opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.28, ease: EASE, delay: i * 0.52 }}
            >
              <span className="font-semibold">{b.title}</span> <Stream text={b.text} delay={i * 520} perWord={30} />
              {b.cite && <Cite n={b.cite} />}
            </motion.li>
          ))}
        </ul>
      )}
      <Beat show={beat >= 3} className="flex items-center gap-[1.6px] text-icon">
        {["landing-copy", "landing-tup", "landing-tdown", "landing-refresh", "landing-lang"].map((i) => (
          <span key={i} className="flex size-6 items-center justify-center">
            <Icon name={i} size={12} />
          </span>
        ))}
      </Beat>
    </div>
  );
}

/** The app's sources side panel: what left the computer, then each source with its number. */
function SourcesPanel({ p, beat }: { p: LandingPreview; beat: number }) {
  const m = p.message;
  return (
    <AnimatePresence initial={false}>
      {beat >= 1 && (
        <motion.div
          initial={{ opacity: 0, x: 40 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.38, ease: EASE, delay: 0.2 }}
          data-focus="c-sources"
          className={sidePanel}
        >
          <div className="flex items-center gap-2 border-b-[0.8px] border-foreground/8 px-[14px] py-[11px]">
            <span className="flex-1 text-[12px] font-semibold text-foreground">{m.sourcesTitle}</span>
            <X aria-hidden className="size-[12px] text-icon" />
          </div>
          <div className="flex flex-col gap-[10px] px-[12px] py-[12px]">
            <p className="flex items-start gap-[6px] rounded-[10px] bg-foreground/5 px-[9px] py-[7px] text-[9.6px] leading-[14px] text-muted-foreground">
              <Lock aria-hidden className="mt-[1.5px] size-[10px] shrink-0" strokeWidth={2} />
              {m.sourcesPrivacy.replace("{query}", m.search.query)}
            </p>
            {m.sources.map((s, i) => (
              <motion.div
                key={s.site}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3, ease: EASE, delay: 0.45 + i * 0.12 }}
                className="flex items-start gap-[8px] rounded-[12px] border-[0.8px] border-foreground/8 px-[10px] py-[9px]"
              >
                <span className="flex h-[16px] min-w-[16px] items-center justify-center rounded-full bg-foreground/8 text-[9px] font-semibold text-muted-foreground">
                  {i + 1}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
                  <span className="flex items-center gap-[5px]">
                    <Favicon site={s.site} tone={s.tone} />
                    <span className="truncate text-[9.6px] text-subtle">{s.site}</span>
                  </span>
                  <span className="truncate text-[11px] font-medium text-foreground">{s.title}</span>
                </span>
              </motion.div>
            ))}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* ── Learning path ────────────────────────────────────────────────────── */

function LearnAnswer({ s, beat }: { s: LandingShowcase; beat: number }) {
  const l = s.learn;
  const picked = beat >= 2;
  const passed = beat >= 3;
  return (
    <div className="flex flex-col gap-[12px] text-foreground">
      <Beat show={beat >= 0} focus="l-path">
        <div className={cn(miniGlass, "flex flex-col gap-[10px] rounded-[16px] px-[14px] py-[12px]")}>
          <div className="flex items-center gap-2">
            <span className="bg-brand-gradient flex size-[26px] items-center justify-center rounded-[8px] text-white">
              <Icon name="nav-cap" size={13} />
            </span>
            <div className="flex flex-1 flex-col">
              <span className="text-[12.4px] font-semibold">{l.path}</span>
              <span className="text-[9.6px] text-muted-foreground">{l.stepOf}</span>
            </div>
            <AnimatePresence>
              {passed && (
                <motion.span
                  initial={{ opacity: 0, scale: 0.8 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ duration: 0.3, ease: EASE, delay: 0.25 }}
                  className="flex items-center gap-1 rounded-full bg-success/15 px-2 py-[3px] text-[9.6px] font-medium text-success-foreground"
                >
                  <Icon name="learn-check" size={10} />
                  {l.unlocked}
                </motion.span>
              )}
            </AnimatePresence>
          </div>
          <div className="grid grid-cols-5 gap-[6px]">
            {l.steps.map((step, i) => {
              const done = i < l.current || (passed && i === l.current);
              const current = passed ? i === l.current + 1 : i === l.current;
              return (
                <div key={step} className="flex min-w-0 flex-col gap-[5px]">
                  <span className="relative h-[4px] overflow-hidden rounded-full bg-foreground/10">
                    <motion.span
                      className="bg-brand-gradient absolute inset-0 origin-left rounded-full"
                      initial={false}
                      animate={{ scaleX: done ? 1 : current ? 0.35 : 0 }}
                      transition={{ duration: 0.5, ease: EASE, delay: done && passed ? 0.1 : 0 }}
                    />
                  </span>
                  <span
                    className={cn(
                      "truncate text-[9.2px] transition-colors",
                      current ? "font-semibold text-foreground" : done ? "text-foreground-secondary" : "text-subtle",
                    )}
                  >
                    {step}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </Beat>

      <Beat show={beat >= 1} focus="l-quiz">
        <div className={cn(miniGlass, "flex flex-col gap-[10px] rounded-[16px] px-[14px] py-[13px]")}>
          <span className="text-[9.6px] font-semibold tracking-[0.4px] text-brand-blue-strong uppercase">{l.quizLabel}</span>
          <p className="font-mono text-[11.2px] leading-[17px]">
            <Stream text={l.question} perWord={26} />
          </p>
          <div className="flex flex-col gap-[6px]">
            {l.options.map((o, i) => {
              const isCorrect = i === l.correct;
              const chosen = picked && isCorrect;
              return (
                <motion.div
                  key={o}
                  data-focus={isCorrect ? "l-option" : undefined}
                  animate={chosen && !passed ? { scale: [1, 0.98, 1] } : { scale: 1 }}
                  transition={{ duration: 0.25 }}
                  className={cn(
                    "flex items-center gap-2 rounded-[10px] border-[0.8px] px-[10px] py-[7px] text-[11.2px] transition-colors duration-300",
                    passed && isCorrect
                      ? "border-success/50 bg-success/12 text-foreground"
                      : chosen
                        ? "border-brand-blue/60 bg-brand-blue/10"
                        : "border-foreground/10",
                  )}
                >
                  <span
                    className={cn(
                      "flex size-[14px] items-center justify-center rounded-full border-[1.2px] transition-colors duration-300",
                      passed && isCorrect ? "border-success bg-success text-white" : chosen ? "border-brand-blue" : "border-foreground/25",
                    )}
                  >
                    {passed && isCorrect && <Icon name="learn-check" size={8} />}
                  </span>
                  {o}
                </motion.div>
              );
            })}
          </div>
          <Beat show={passed}>
            <p className="text-[11px] font-medium text-success-foreground">{l.correctLabel}</p>
          </Beat>
        </div>
      </Beat>
    </div>
  );
}

/* ── Rules ────────────────────────────────────────────────────────────── */

function RulesAnswer({ s, beat }: { s: LandingShowcase; beat: number }) {
  const r = s.rules;
  return (
    <div className="flex flex-col items-start gap-[11px] text-foreground">
      {beat >= 0 && (
        <ul data-focus="r-bullets" className="list-disc pl-[18.6px] text-[12.4px] leading-[20.8px]">
          {r.bullets.map((b, i) => (
            <motion.li
              key={b.title}
              initial={{ opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.28, ease: EASE, delay: i * 0.5 }}
            >
              <span className="font-semibold">{b.title}</span> <Stream text={b.text} delay={i * 500} perWord={28} />
            </motion.li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Small copy of the app's switch: 44 × 24 at 0.8×, primary when on. */
function MiniSwitch({ on, delay = 0, focus }: { on: boolean; delay?: number; focus?: string }) {
  return (
    <span
      data-focus={focus}
      className={cn(
        "relative inline-flex h-[17px] w-[30px] shrink-0 items-center rounded-full transition-colors duration-200",
        on ? "bg-primary" : "bg-foreground/22 inset-ring-[1.2px] inset-ring-foreground/45 dark:inset-ring-0",
      )}
      style={{ transitionDelay: `${delay}s` }}
    >
      <motion.span
        className="absolute top-[2px] left-[2px] size-[13px] rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.25)]"
        initial={false}
        animate={{ x: on ? 13 : 0 }}
        transition={{ duration: 0.2, ease: EASE, delay }}
      />
    </span>
  );
}

function RuleLine({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-[10px] px-[12px] py-[8px]">
      <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-foreground">{title}</span>
      {children}
    </div>
  );
}

function GroupHead({ title, extra, open = true }: { title: string; extra?: ReactNode; open?: boolean }) {
  return (
    <div className="flex items-center gap-[6px] px-[12px] pt-[10px] pb-[4px]">
      <ChevronRight aria-hidden className={cn("size-[11px] text-icon", open && "rotate-90")} />
      <span className="flex-1 text-[10px] font-semibold tracking-[0.3px] text-muted-foreground uppercase">{title}</span>
      {extra}
    </div>
  );
}

/**
 * The app's rules panel, made small: web search pinned on top, then the groups. The pointer opens it from the
 * composer's shield and switches "Follow the format you ask for" off; the banner then says a rule is off.
 */
function RulesPanelMini({ s, beat }: { s: LandingShowcase; beat: number }) {
  const r = s.rules;
  const off = beat >= 2;
  const flip = CLICK_LANDS + 0.05;
  return (
    <AnimatePresence initial={false}>
      {beat >= 1 && (
        <motion.div
          initial={{ opacity: 0, x: 40 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.36, ease: EASE, delay: CLICK_LANDS }}
          data-focus="r-panel"
          className={sidePanel}
        >
          <div className="flex items-center gap-[8px] border-b-[0.8px] border-foreground/8 px-[14px] py-[11px]">
            <span className="flex size-[24px] items-center justify-center rounded-[7px] bg-foreground/8 text-foreground">
              <ShieldCheck aria-hidden className="size-[13px]" strokeWidth={1.9} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-[12px] font-semibold text-foreground">{r.panelTitle}</span>
              <span className="truncate text-[9.2px] text-muted-foreground">{r.panelIntro}</span>
            </span>
            <X aria-hidden className="size-[12px] text-icon" />
          </div>

          <div className="flex flex-col gap-[8px] px-[10px] py-[10px]">

            <div className="flex items-start gap-[9px] rounded-[12px] border-[0.8px] border-foreground/8 px-[11px] py-[9px]">
              <Globe aria-hidden className="mt-[2px] size-[13px] shrink-0 text-foreground" strokeWidth={1.9} />
              <span className="flex min-w-0 flex-1 flex-col gap-[2px]">
                <span className="text-[11px] font-medium text-foreground">{r.webSearch.title}</span>
                <span className="text-[9.2px] leading-[13px] text-muted-foreground">{r.webSearch.note}</span>
              </span>
              <MiniSwitch on />
            </div>

            <div className="flex flex-col rounded-[12px] border-[0.8px] border-foreground/8 pb-[4px]">
              <GroupHead
                title={r.quality.title}
                extra={
                  off ? (
                    <motion.span
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ delay: flip }}
                      className="rounded-full bg-brand-orange-soft px-[6px] py-[1px] text-[8.8px] font-semibold text-orange-foreground"
                    >
                      {r.groupOff}
                    </motion.span>
                  ) : null
                }
              />
              {r.quality.rules.map((title, i) => (
                <RuleLine key={title} title={title}>
                  {i === 0 && off && (
                    <motion.span
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ delay: flip }}
                      className="text-[9.2px] font-medium text-orange-foreground"
                    >
                      {r.off}
                    </motion.span>
                  )}
                  <MiniSwitch on={!(i === 0 && off)} delay={i === 0 ? flip : 0} focus={i === 0 ? "r-switch" : undefined} />
                </RuleLine>
              ))}
            </div>

            <div className="flex flex-col rounded-[12px] border-[0.8px] border-foreground/8 pb-[6px]">
              <GroupHead title={r.safety.title} open={false} extra={<span className="text-[9.2px] text-subtle">{r.safety.count}</span>} />
            </div>

            <div className="flex flex-col rounded-[12px] border-[0.8px] border-foreground/8 pb-[4px]">
              <GroupHead title={r.protection.title} />
              <RuleLine title={r.protection.rule}>
                <span className="flex items-center gap-[4px] text-[9.2px] text-muted-foreground">
                  <Lock aria-hidden className="size-[10px]" strokeWidth={2} />
                  {r.protection.locked}
                </span>
              </RuleLine>
            </div>
          </div>
          {/* At the bottom, so the rows (and the switch the pointer just clicked) stay where they are. */}
          <AnimatePresence initial={false}>
            {off && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3, ease: EASE, delay: flip + 0.2 }}
                className="absolute inset-x-[10px] bottom-[10px] flex flex-col gap-[3px] rounded-[12px] bg-brand-orange-soft px-[11px] py-[8px]"
              >
                <span className="text-[10.4px] font-semibold text-orange-foreground">
                  {r.banner} <span className="font-normal text-foreground-secondary">{r.bannerDetail}</span>
                </span>
                <span className="text-[9.6px] font-medium text-foreground underline underline-offset-2">{r.turnAllOn}</span>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* ── Documents (RAG) ──────────────────────────────────────────────────── */

function DocsAnswer({ s, beat }: { s: LandingShowcase; beat: number }) {
  const d = s.docs;
  return (
    <div className="flex flex-col items-start gap-[11px] text-foreground">
      <Beat show={beat >= 0} className="flex flex-col gap-[8px]" focus="d-files">
        <div className="flex items-center gap-[4.8px] text-subtle">
          <Icon name="doc-book-sm" size={11.2} />
          <span className="text-[10.4px]">{d.searching}</span>
        </div>
        <div className="flex flex-wrap gap-[6px]">
          {d.files.map((f, i) => (
            <motion.span
              key={f}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.25, ease: EASE, delay: i * 0.1 }}
              className={cn(miniGlass, "flex items-center gap-[5px] rounded-full px-[9px] py-[4px] text-[9.6px] font-medium")}
            >
              <Icon name="doc-file-sm" size={10} className="text-icon" />
              {f}
            </motion.span>
          ))}
        </div>
      </Beat>
      <Beat show={beat >= 1} className="flex flex-col items-start gap-[8px]" focus="d-answer">
        <p className="text-[12.4px] leading-[20.8px]">
          <Stream text={d.answer} />
        </p>
        <span className="flex items-center gap-[5px] rounded-full bg-brand-orange/14 px-[9px] py-[4px] text-[9.6px] font-medium text-foreground">
          <Icon name="doc-file-sm" size={10} />
          {d.citation}
        </span>
      </Beat>
    </div>
  );
}

function DocViewer({ s, beat }: { s: LandingShowcase; beat: number }) {
  const d = s.docs;
  const lit = beat >= 3;
  return (
    <AnimatePresence initial={false}>
      {beat >= 2 && (
        <motion.div
          initial={{ opacity: 0, x: 40 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.38, ease: EASE }}
          data-focus="d-viewer"
          className={sidePanel}
        >
          <div className="flex items-center gap-2 border-b-[0.8px] border-foreground/8 px-[14px] py-[11px]">
            <span className="flex size-[24px] items-center justify-center rounded-[7px] bg-brand-orange/15 text-brand-orange">
              <Icon name="doc-file-sm" size={12} />
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[11.2px] font-semibold text-foreground">{d.fileName}</span>
              <span className="text-[9.2px] text-muted-foreground">{d.fileMeta}</span>
            </div>
            <Icon name="doc-x" size={12} className="text-icon" />
          </div>
          <div className="flex flex-col gap-[10px] px-[18px] py-[16px] text-foreground">
            <span className="text-[13px] font-semibold">{d.heading}</span>
            <p className="text-[11.2px] leading-[19px] text-foreground-secondary">
              {d.before}
              <span
                data-focus="d-highlight"
                className={cn(
                  "rounded-[3px] box-decoration-clone px-[2px] transition-colors duration-500",
                  lit ? "bg-brand-orange/25 text-foreground" : "bg-transparent",
                )}
              >
                {d.highlight}
              </span>
              {d.after}
            </p>
            {[92, 100, 84, 96, 70].map((w, i) => (
              <span key={i} className="h-[7px] rounded-full bg-foreground/7" style={{ width: `${w}%` }} />
            ))}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
