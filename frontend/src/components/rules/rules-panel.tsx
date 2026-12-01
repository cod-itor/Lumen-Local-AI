"use client";

import { Collapsible } from "@base-ui/react/collapsible";
import { Dialog } from "@base-ui/react/dialog";
import { AnimatePresence, motion } from "motion/react";
import {
  ChevronDown,
  Globe,
  Info,
  KeyRound,
  ListChecks,
  Lock,
  RotateCcw,
  Search,
  ShieldCheck,
  ShieldOff,
  TriangleAlert,
  X,
  type LucideIcon,
} from "lucide-react";
import { memo, startTransition, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { format } from "@/i18n/messages";
import { useLocale, useMessages } from "@/i18n/provider";
import { DUR, EASE } from "@/lib/motion";
import {
  WEB_SEARCH_RULE,
  clearRulesFocus,
  loadRules,
  noticeRulesOff,
  ruleText,
  rulesFocusTarget,
  rulesOpener,
  setRuleEnabled,
  setRulesPanelOpen,
  turnAllRulesOn,
  useRules,
  type RuleDto,
  type RuleGroupDto,
  type RuleGroupId,
} from "@/lib/rules";
import { cn } from "@/lib/utils";
import { RuleSwitch } from "./rule-switch";

/** Rows mounted in the opening frame (enough to fill the first screen); the rest follow right after. */
const FIRST_ROWS = 6;
const noop = () => {};

const GROUP_ICON: Record<RuleGroupId, LucideIcon> = { SAFETY: ShieldCheck, QUALITY: ListChecks, PROTECTION: KeyRound };

function pinnedRule(data: { groups: RuleGroupDto[] } | null) {
  for (const g of data?.groups ?? []) {
    const r = g.rules.find((x) => x.id === WEB_SEARCH_RULE && !x.locked);
    if (r) return { rule: r, group: g.id };
  }
  return null;
}

/** Search over both languages, so an English word finds a rule while the app is in Khmer. */
function ruleMatches(r: RuleDto, q: string, extra = "") {
  const words = q.split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [r.id, ruleText(r.title, "en"), ruleText(r.title, "km"), ruleText(r.description, "en"), ruleText(r.description, "km"), extra]
    .join(" ")
    .toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** Opened on one rule (`openRulesPanel(id)`): start on its switch instead of Close. */
function focusSwitch(): HTMLElement | true {
  const id = rulesFocusTarget();
  return (id && document.querySelector<HTMLElement>(`[data-rule-switch="${CSS.escape(id)}"]`)) || true;
}

/**
 * The rules panel. A side sheet on tablets and desktops (the chat stays in view on the left, so a person can switch a
 * rule and re-ask without losing their place); a bottom sheet on phones (thumb reach, the usual mobile pattern).
 * Mount it once per page; open it with `openRulesPanel()` from lib/rules.
 */
export function RulesPanel() {
  const { panelOpen } = useRules();
  // A Safety rule waiting for "Turn off". (Escape inside the confirmation cancels it first: see RuleRow.)
  const [confirming, setConfirming] = useState<string | null>(null);

  return (
    <Dialog.Root
      open={panelOpen}
      onOpenChange={(open) => {
        if (!open) setConfirming(null);
        setRulesPanelOpen(open);
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop
          className={cn(
            "fixed inset-0 z-[70] bg-black/25 dark:bg-black/45",
            "transition-opacity duration-320 ease-out-smooth data-ending-style:duration-160",
            "data-starting-style:opacity-0 data-ending-style:opacity-0",
          )}
        />
        <Dialog.Popup
          initialFocus={focusSwitch}
          finalFocus={() => rulesOpener() ?? true}
          className={cn(
            "fixed z-[70] flex flex-col overflow-clip bg-popover text-popover-foreground outline-none",
            "shadow-glass ring-1 ring-foreground/10",
            // Phone: bottom sheet.
            "inset-x-0 bottom-0 max-h-[90dvh] rounded-t-[28px] pb-[env(safe-area-inset-bottom)]",
            "data-starting-style:translate-y-full data-ending-style:translate-y-full",
            // Tablet / desktop: floating side sheet, the same inset and radius as the app's sidebar.
            "sm:inset-x-auto sm:top-3 sm:right-3 sm:bottom-3 sm:max-h-none sm:w-[440px] sm:rounded-[28px] sm:pb-0",
            "sm:data-starting-style:translate-x-10 sm:data-starting-style:translate-y-0 sm:data-starting-style:opacity-0",
            "sm:data-ending-style:translate-x-10 sm:data-ending-style:translate-y-0 sm:data-ending-style:opacity-0",
            "transition-[translate,opacity] duration-320 ease-out-smooth will-change-transform data-ending-style:duration-160",
          )}
        >
          <PanelBody confirming={confirming} setConfirming={setConfirming} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PanelBody({ confirming, setConfirming }: { confirming: string | null; setConfirming: (id: string | null) => void }) {
  const m = useMessages().rules;
  const locale = useLocale();
  const { status, data, disabled, error, saveError, focusRule } = useRules();
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query.trim().toLowerCase());
  const [announce, setAnnounce] = useState("");
  const off = useMemo(() => new Set(disabled), [disabled]);
  const canSwitch = data?.canSwitch ?? false;

  // Web search is pinned above the groups (it is the only place to turn it on or off) and left out of its group, so
  // there is one switch for it. A locked or missing rule is not pinned.
  const pinned = pinnedRule(data);
  const matches = (r: RuleDto, extra = "") => ruleMatches(r, q, extra);
  const groups = useMemo(() => {
    if (!data) return [];
    const pin = pinnedRule(data)?.rule.id;
    return data.groups.map((g) => ({ group: g, rules: g.rules.filter((r) => r.id !== pin && ruleMatches(r, q)) }));
  }, [data, q]);
  const showPinned = !!pinned && matches(pinned.rule, m.webSearchNote);
  const matchCount = groups.reduce((n, g) => n + g.rules.length, 0) + (showPinned ? 1 : 0);

  // Opened on one rule: clear the search so it is in view; its group opens and the row takes focus (RuleRow).
  const focusGroup = data?.groups.find((g) => g.rules.some((r) => r.id === focusRule))?.id ?? null;
  const [focusSeen, setFocusSeen] = useState<string | null>(null);
  if (focusRule !== focusSeen) {
    setFocusSeen(focusRule);
    if (focusRule && query) setQuery("");
  }

  const titleOf = (id: string | null) => {
    const r = data?.groups.flatMap((g) => g.rules).find((x) => x.id === id);
    return r ? ruleText(r.title, locale) : (id ?? "");
  };

  // Search results are announced once the typing settles.
  useEffect(() => {
    if (!q || status !== "ready") return;
    const t = setTimeout(
      () => setAnnounce(matchCount === 0 ? format(m.noMatches, { q: query.trim() }) : matchCount === 1 ? m.matchesOne : format(m.matches, { count: matchCount })),
      450,
    );
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- announce for the settled query only
  }, [q, matchCount, status]);

  // A failed save rolls the switch back; say so in words (visible and announced).
  const [dismissedAt, setDismissedAt] = useState(0);
  const failure =
    saveError && saveError.at !== dismissedAt
      ? saveError.ruleId
        ? format(m.saveFailed, { rule: titleOf(saveError.ruleId) })
        : m.saveFailedAll
      : null;
  useEffect(() => {
    if (!saveError) return;
    const t = setTimeout(() => setDismissedAt(saveError.at), 7000);
    return () => clearTimeout(t);
  }, [saveError]);

  // Stable handlers, so a switch re-renders its own row only (RuleRow is memoized).
  const toggle = useCallback(
    (rule: RuleDto, group: RuleGroupId, on: boolean) => {
      if (!canSwitch || rule.locked) return;
      if (!on && group === "SAFETY" && rule.id !== WEB_SEARCH_RULE) {
        setConfirming(rule.id);
        return;
      }
      setConfirming(null);
      setRuleEnabled(rule.id, on);
      setAnnounce(format(on ? m.announceOn : m.announceOff, { rule: ruleText(rule.title, locale) }));
    },
    [canSwitch, m, locale, setConfirming],
  );
  const confirmOff = useCallback(
    (rule: RuleDto) => {
      setConfirming(null);
      setRuleEnabled(rule.id, false);
      setAnnounce(format(m.announceOff, { rule: ruleText(rule.title, locale) }));
    },
    [m, locale, setConfirming],
  );
  const cancelConfirm = useCallback(() => setConfirming(null), [setConfirming]);

  // Web search alone being off is a preference (its card says Off), not a warning; with other rules it is listed too.
  const offCount = noticeRulesOff(disabled).length;

  // The first frame of the opening shows the top of the list only; the rest mounts right after, in a transition that
  // React splits into short slices, so the sheet starts moving at once on slow phones. Opened on a rule: all at once.
  const [full, setFull] = useState(false);
  useEffect(() => {
    const raf = requestAnimationFrame(() => startTransition(() => setFull(true)));
    return () => cancelAnimationFrame(raf);
  }, []);
  const rowBudget = full || focusRule || q ? Infinity : FIRST_ROWS;

  return (
    <>
      <div aria-hidden className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-foreground/20 sm:hidden" />

      {/* Fixed top: title, intro, search, banner. Only the list below scrolls. */}
      <div className="flex shrink-0 flex-col gap-3 px-5 pt-3 pb-3 sm:pt-5">
        <div className="flex items-start gap-3">
          <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-foreground/8 text-foreground">
            <ShieldCheck className="size-[18px]" strokeWidth={1.9} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1 pt-[7px]">
            <Dialog.Title className="text-[17px] leading-[22px] font-semibold tracking-[-0.2px] text-foreground">{m.title}</Dialog.Title>
          </div>
          <Dialog.Close
            aria-label={m.close}
            className="relative -mt-0.5 -mr-1.5 flex size-9 shrink-0 items-center justify-center rounded-xl text-icon transition-colors outline-none after:absolute after:-inset-1 hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/60"
          >
            <X className="size-[18px]" />
          </Dialog.Close>
        </div>
        <Dialog.Description className="text-[13.5px] leading-[20px] text-muted-foreground">{m.intro}</Dialog.Description>

        {status === "ready" && (
          <div className="relative">
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={m.search}
              aria-label={m.search}
              className={cn(
                "h-11 w-full rounded-2xl border border-input bg-foreground/[0.04] pr-10 pl-10 text-[15px] text-foreground outline-none sm:h-10 sm:text-[14px]",
                "transition-[border-color,box-shadow] duration-160 placeholder:text-placeholder",
                "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40 [&::-webkit-search-cancel-button]:hidden",
              )}
            />
            {query && (
              <button
                type="button"
                aria-label={m.clearSearch}
                onClick={() => setQuery("")}
                className="absolute top-1/2 right-1.5 flex size-8 -translate-y-1/2 items-center justify-center rounded-xl text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/60"
              >
                <X className="size-4" />
              </button>
            )}
          </div>
        )}

        <AnimatePresence initial={false}>
          {status === "ready" && !canSwitch && (
            <Reveal key="ro">
              <div className="flex items-start gap-2.5 rounded-2xl bg-foreground/6 px-3.5 py-3">
                <Info aria-hidden className="mt-px size-4 shrink-0 text-muted-foreground" />
                <p className="text-[13px] leading-[19px] text-foreground-secondary">{m.readOnly}</p>
              </div>
            </Reveal>
          )}
          {status === "ready" && offCount > 0 && (
            <Reveal key="banner">
              <div className="flex flex-col gap-2.5 rounded-2xl border border-brand-orange-line/60 bg-brand-orange-soft px-3.5 py-3">
                <div className="flex items-start gap-2.5">
                  <ShieldOff aria-hidden className="mt-px size-4 shrink-0 text-orange-foreground" />
                  <p className="text-[13px] leading-[19px] text-foreground">
                    <span className="font-semibold">{offCount === 1 ? m.bannerOne : format(m.bannerMany, { count: offCount })}</span>{" "}
                    {m.bannerDetail}
                  </p>
                </div>
                {canSwitch && (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirming(null);
                      turnAllRulesOn();
                      setAnnounce(m.announceAllOn);
                    }}
                    className="bg-primary-fill flex h-9 items-center gap-1.5 self-start rounded-full px-3.5 text-[13px] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/60 active:translate-y-px"
                  >
                    <RotateCcw aria-hidden className="size-3.5" />
                    {m.turnAllOn}
                  </button>
                )}
              </div>
            </Reveal>
          )}
          {failure && (
            <Reveal key="fail">
              <div className="flex items-start gap-2.5 rounded-2xl border border-destructive/40 bg-destructive/10 px-3.5 py-3">
                <TriangleAlert aria-hidden className="mt-px size-4 shrink-0 text-destructive" />
                <p className="text-[13px] leading-[19px] text-foreground">{failure}</p>
              </div>
            </Reveal>
          )}
        </AnimatePresence>
      </div>

      <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-border px-2.5 pt-2 pb-4 [scrollbar-gutter:stable]">
        {status === "ready" && data ? (
          matchCount === 0 ? (
            <p className="px-3 py-10 text-center text-[13.5px] text-muted-foreground">{format(m.noMatches, { q: query.trim() })}</p>
          ) : (
            <>
              {showPinned && pinned && (
                <section aria-label={ruleText(pinned.rule.title, locale)} className="px-0.5 pt-1.5 pb-2">
                  <ul>
                    <RuleRow
                      rule={pinned.rule}
                      group={pinned.group}
                      isOff={off.has(pinned.rule.id)}
                      canSwitch={canSwitch}
                      confirming={false}
                      onToggle={toggle}
                      onConfirm={noop}
                      onCancel={noop}
                      pinned={{ icon: Globe, note: m.webSearchNote }}
                      focusMe={focusRule === pinned.rule.id && status === "ready"}
                    />
                  </ul>
                </section>
              )}
              {groups.map(({ group, rules }, gi) => {
                const before = groups.slice(0, gi).reduce((n, g) => n + g.rules.length, 0);
                const room = rowBudget - before;
                return rules.length === 0 || room <= 0 ? null : (
                  <RuleGroup
                    key={group.id}
                    group={group}
                    rules={room < rules.length ? rules.slice(0, room) : rules}
                    focusRule={focusGroup === group.id ? focusRule : null}
                    searching={!!q}
                    off={off}
                    canSwitch={canSwitch}
                    confirming={confirming}
                    onToggle={toggle}
                    onConfirm={confirmOff}
                    onCancel={cancelConfirm}
                  />
                );
              })}
            </>
          )
        ) : status === "error" ? (
          <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
            <span aria-hidden className="flex size-10 items-center justify-center rounded-2xl bg-foreground/8 text-muted-foreground">
              <TriangleAlert className="size-5" />
            </span>
            <p className="text-[14.5px] font-medium text-foreground">{m.loadError}</p>
            {error === "aiDown" && <p className="max-w-[320px] text-[13px] leading-[19px] text-muted-foreground">{m.aiDown}</p>}
            <button
              type="button"
              onClick={() => void loadRules(true)}
              className="mt-1 flex h-10 items-center gap-1.5 rounded-full border border-border px-4 text-[13.5px] font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/60"
            >
              <RotateCcw aria-hidden className="size-3.5" />
              {m.tryAgain}
            </button>
          </div>
        ) : (
          <Skeleton label={m.loading} />
        )}
      </div>

      {status === "ready" && data && (
        <div className="flex shrink-0 items-start gap-2 border-t border-border px-5 py-3">
          <Info aria-hidden className="mt-[2px] size-3.5 shrink-0 text-subtle" />
          <p className="flex-1 text-[12px] leading-[17px] text-subtle">
            {m.modelTestNote}
            {data.rulesVersion && <span className="tabular-nums"> · {format(m.version, { v: data.rulesVersion })}</span>}
          </p>
        </div>
      )}

      {/* One polite announcement at a time: switches, saves, search results. */}
      <p role="status" aria-live="polite" aria-atomic className="sr-only">
        {failure ?? announce}
      </p>
    </>
  );
}

type GroupProps = {
  group: RuleGroupDto;
  rules: RuleDto[];
  /** A rule in this group the panel was opened on: the group opens and that row takes focus. */
  focusRule: string | null;
  searching: boolean;
  off: Set<string>;
  canSwitch: boolean;
  confirming: string | null;
  onToggle: (rule: RuleDto, group: RuleGroupId, on: boolean) => void;
  onConfirm: (rule: RuleDto) => void;
  onCancel: () => void;
};

// A switch changes `off` for one group only; the other groups skip rendering.
const sameGroup = (a: GroupProps, b: GroupProps) =>
  a.group === b.group &&
  a.focusRule === b.focusRule &&
  a.searching === b.searching &&
  a.canSwitch === b.canSwitch &&
  a.onToggle === b.onToggle &&
  a.onConfirm === b.onConfirm &&
  a.onCancel === b.onCancel &&
  a.rules.length === b.rules.length &&
  a.rules.every((r, i) => r === b.rules[i]) &&
  a.group.rules.every((r) => a.off.has(r.id) === b.off.has(r.id) && (a.confirming === r.id) === (b.confirming === r.id));

const RuleGroup = memo(function RuleGroup({
  group,
  rules,
  focusRule,
  searching,
  off,
  canSwitch,
  confirming,
  onToggle,
  onConfirm,
  onCancel,
}: GroupProps) {
  const m = useMessages().rules;
  const locale = useLocale();
  const [open, setOpen] = useState(true);
  const [focusSeen, setFocusSeen] = useState<string | null>(null);
  if (focusRule !== focusSeen) {
    setFocusSeen(focusRule);
    if (focusRule && !open) setOpen(true);
  }
  const headingId = useId();
  const Icon = GROUP_ICON[group.id] ?? ShieldCheck;
  // The pinned web search rule is shown above the groups, so it is not counted here.
  const listed = group.rules.filter((r) => r.id !== WEB_SEARCH_RULE || r.locked);
  const offHere = listed.filter((r) => off.has(r.id)).length;
  const shown = searching || open;

  return (
    <section aria-labelledby={headingId} className="pt-1 [contain-intrinsic-size:auto_640px] [content-visibility:auto]">
      <Collapsible.Root open={shown} onOpenChange={(v) => !searching && setOpen(v)}>
        <h3 id={headingId} className="sticky top-0 z-10 -mx-2.5 bg-popover px-2.5">
          <Collapsible.Trigger
            className={cn(
              "group flex min-h-12 w-full items-center gap-3 rounded-2xl px-3 py-2 text-left outline-none",
              "transition-colors duration-160 hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/60",
            )}
          >
            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.9} />
            <span className="min-w-0 flex-1 text-[14.5px] font-semibold text-foreground">{ruleText(group.title, locale)}</span>
            {offHere > 0 && (
              <span className="rounded-full bg-brand-orange-soft px-2 py-0.5 text-[11.5px] font-semibold text-orange-foreground tabular-nums">
                {format(m.groupOff, { count: offHere })}
              </span>
            )}
            <span className="text-[12px] text-subtle tabular-nums">{format(m.groupCount, { count: listed.length })}</span>
            <ChevronDown
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground transition-transform duration-240 ease-out-smooth group-data-panel-open:rotate-180"
            />
          </Collapsible.Trigger>
        </h3>
        <Collapsible.Panel
          className={cn(
            "h-(--collapsible-panel-height) overflow-hidden",
            "transition-[height] duration-240 ease-out-smooth data-starting-style:h-0 data-ending-style:h-0",
          )}
        >
          <p className="px-3 pt-0.5 pb-2 text-[12.5px] leading-[18px] text-muted-foreground">{ruleText(group.description, locale)}</p>
          <ul className="flex flex-col gap-0.5">
            {rules.map((r) => (
              <RuleRow
                key={r.id}
                rule={r}
                group={group.id}
                isOff={off.has(r.id)}
                canSwitch={canSwitch}
                confirming={confirming === r.id}
                focusMe={focusRule === r.id}
                onToggle={onToggle}
                onConfirm={onConfirm}
                onCancel={onCancel}
              />
            ))}
          </ul>
        </Collapsible.Panel>
      </Collapsible.Root>
    </section>
  );
}, sameGroup);

type RowProps = {
  rule: RuleDto;
  group: RuleGroupId;
  isOff: boolean;
  canSwitch: boolean;
  confirming: boolean;
  onToggle: (rule: RuleDto, group: RuleGroupId, on: boolean) => void;
  onConfirm: (rule: RuleDto) => void;
  onCancel: () => void;
  /** The pinned web search row: an icon tile and a privacy note. */
  pinned?: { icon: LucideIcon; note: string };
  /** The panel was opened on this rule: scroll to it, focus its switch and mark it for a moment. */
  focusMe?: boolean;
};

// Every PATCH answer and re-read brings new rule objects with the same text; compare what a row shows.
const sameText = (a: RuleDto, b: RuleDto) =>
  a === b ||
  (a.id === b.id &&
    a.locked === b.locked &&
    JSON.stringify([a.title, a.description, a.lockedReason]) === JSON.stringify([b.title, b.description, b.lockedReason]));
const sameRow = (a: RowProps, b: RowProps) =>
  a.isOff === b.isOff &&
  a.canSwitch === b.canSwitch &&
  a.confirming === b.confirming &&
  a.focusMe === b.focusMe &&
  a.group === b.group &&
  a.onToggle === b.onToggle &&
  a.onConfirm === b.onConfirm &&
  a.onCancel === b.onCancel &&
  a.pinned?.icon === b.pinned?.icon &&
  a.pinned?.note === b.pinned?.note &&
  sameText(a.rule, b.rule);

const RuleRow = memo(function RuleRow({
  rule,
  group,
  isOff,
  canSwitch,
  confirming,
  onToggle,
  onConfirm,
  onCancel,
  pinned,
  focusMe = false,
}: RowProps) {
  const m = useMessages().rules;
  const locale = useLocale();
  const id = useId();
  const rowRef = useRef<HTMLLIElement>(null);
  const [marked, setMarked] = useState(false);
  const [markSeen, setMarkSeen] = useState(false);
  if (focusMe !== markSeen) {
    setMarkSeen(focusMe);
    if (focusMe) setMarked(true);
  }
  useEffect(() => {
    if (!focusMe) return;
    // After the dialog's own first focus (and the group's opening) have run.
    const raf = requestAnimationFrame(() => {
      rowRef.current?.scrollIntoView({ block: "center", behavior: "instant" });
      switchRef.current?.focus({ preventScroll: true });
      clearRulesFocus();
    });
    return () => cancelAnimationFrame(raf);
  }, [focusMe]);
  useEffect(() => {
    if (!marked) return;
    const t = setTimeout(() => setMarked(false), 1800);
    return () => clearTimeout(t);
  }, [marked]);
  const PinIcon = pinned?.icon;
  const switchRef = useRef<HTMLElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const title = ruleText(rule.title, locale);
  const reason = ruleText(rule.lockedReason, locale);

  // Into the confirmation when it opens (on the safe choice); back to the switch when it goes away, whatever closed it
  // (Escape included), unless the person already moved focus somewhere else.
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (confirming) keepRef.current?.focus();
    else if (wasConfirming.current) {
      const a = document.activeElement;
      const inConfirm = !!a && !!a.closest(`[data-confirm="${id}"]`);
      if (!a || a === document.body || a.getAttribute("role") === "dialog" || inConfirm) switchRef.current?.focus();
    }
    wasConfirming.current = confirming;
  }, [confirming, id]);

  const cancel = () => {
    onCancel();
    switchRef.current?.focus();
  };

  return (
    <li
      ref={rowRef}
      className={cn(
        "flex scroll-my-14 flex-col rounded-2xl px-3 py-3 transition-[background-color,box-shadow] duration-240 ease-out-smooth",
        pinned && "border border-border py-3.5",
        isOff ? "bg-brand-orange-soft" : confirming ? "bg-foreground/5" : pinned ? "bg-foreground/[0.03]" : "",
        marked && "ring-2 ring-ring/55",
      )}
    >
      <div className="flex items-start gap-3">
        {PinIcon && (
          <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-foreground/8 text-foreground">
            <PinIcon className="size-[18px]" strokeWidth={1.9} />
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span id={`${id}-t`} className="text-[14.5px] leading-[20px] font-medium break-words text-foreground">
            {title}
          </span>
          <span id={`${id}-d`} className="text-[13px] leading-[19px] break-words text-muted-foreground">
            {ruleText(rule.description, locale)}
            {rule.locked && reason && <span className="sr-only"> {format(m.lockedAria, { reason })}</span>}
            {pinned && <span className="sr-only"> {pinned.note}</span>}
          </span>
          {pinned && (
            <span aria-hidden className="mt-1 flex items-start gap-1.5 text-[12.5px] leading-[18px] text-subtle">
              <Info className="mt-[2px] size-3 shrink-0" />
              {pinned.note}
            </span>
          )}
          {rule.locked && reason && (
            <span aria-hidden className="mt-1 flex items-start gap-1.5 text-[12.5px] leading-[18px] text-subtle">
              <Lock className="mt-[2px] size-3 shrink-0" />
              {reason}
            </span>
          )}
        </div>
        {rule.locked ? (
          <span className="mt-0.5 flex h-6 shrink-0 items-center gap-1 rounded-full bg-foreground/8 px-2.5 text-[11.5px] font-medium whitespace-nowrap text-muted-foreground">
            <Lock aria-hidden className="size-3" />
            {m.locked}
          </span>
        ) : (
          <RuleSwitch
            ref={switchRef}
            checked={!isOff}
            readOnly={!canSwitch}
            onCheckedChange={(v) => onToggle(rule, group, v)}
            labelledBy={`${id}-t`}
            describedBy={`${id}-d`}
            ruleId={rule.id}
          />
        )}
      </div>

      <AnimatePresence initial={false}>
        {confirming && (
          <Reveal key="confirm">
            <div
              data-confirm={id}
              onKeyDown={(e) => {
                // Escape here means "no", not "close the panel".
                if (e.key !== "Escape") return;
                e.stopPropagation();
                cancel();
              }}
              role="group"
              aria-labelledby={`${id}-ct`} aria-describedby={`${id}-cb`} className="mt-3 flex flex-col gap-3 rounded-xl border border-border bg-popover p-3.5">
              <p id={`${id}-ct`} className="text-[13.5px] leading-[19px] font-semibold text-foreground">
                {format(m.confirmTitle, { rule: title })}
              </p>
              <p id={`${id}-cb`} className="-mt-1.5 text-[13px] leading-[19px] text-muted-foreground">
                {m.confirmBody}
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <button
                  ref={keepRef}
                  type="button"
                  onClick={cancel}
                  className="flex h-9 items-center rounded-full px-3.5 text-[13px] font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/60"
                >
                  {m.keepOn}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onConfirm(rule);
                    switchRef.current?.focus();
                  }}
                  className="bg-primary-fill flex h-9 items-center rounded-full px-4 text-[13px] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/60 active:translate-y-px"
                >
                  {m.turnOff}
                </button>
              </div>
            </div>
          </Reveal>
        )}
      </AnimatePresence>
    </li>
  );
}, sameRow);

/** Height + fade in/out for blocks that appear inside the panel (banner, notices, confirmation). */
function Reveal({ children }: { children: React.ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: "auto" }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ duration: DUR.base, ease: EASE }}
      className="overflow-hidden"
    >
      {children}
    </motion.div>
  );
}

function Skeleton({ label }: { label: string }) {
  return (
    <div aria-busy className="flex flex-col gap-1 px-3 pt-2">
      <span className="sr-only">{label}</span>
      {[5, 4, 3].map((rows, g) => (
        <div key={g} aria-hidden className="flex flex-col gap-1 pb-3">
          <div className="flex h-12 items-center gap-3">
            <span className="size-4 animate-pulse rounded bg-foreground/10" />
            <span className="h-3.5 w-28 animate-pulse rounded-full bg-foreground/10" />
          </div>
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className="flex items-start gap-3 py-2.5">
              <div className="flex flex-1 flex-col gap-2">
                <span className="h-3 animate-pulse rounded-full bg-foreground/10" style={{ width: `${48 + ((i * 17 + g * 11) % 35)}%` }} />
                <span className="h-2.5 animate-pulse rounded-full bg-foreground/6" style={{ width: `${70 + ((i * 13) % 25)}%` }} />
              </div>
              <span className="h-6 w-11 animate-pulse rounded-full bg-foreground/10" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
