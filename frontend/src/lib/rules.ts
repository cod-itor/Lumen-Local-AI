"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { Locale } from "@/i18n/config";
import { api, ApiError } from "@/lib/api";

/**
 * The rules panel's data (ticket "Rules panel", contract `GET /api/rules`, `PATCH /api/rules`): every rule the harness
 * applies, grouped, with the account's switches. One module-level store, so the header icon, the panel, the Settings
 * entry and the "rules off" mark on answers all read the same state.
 */

/** Titles and descriptions come from the AI service in both languages; a plain string is accepted too. */
export type RuleText = string | { EN?: string; KM?: string };
export type RuleGroupId = "SAFETY" | "QUALITY" | "PROTECTION";

export interface RuleDto {
  id: string;
  title: RuleText;
  description: RuleText;
  locked: boolean;
  lockedReason?: RuleText | null;
  enabled: boolean;
}

export interface RuleGroupDto {
  id: RuleGroupId;
  title: RuleText;
  description: RuleText;
  rules: RuleDto[];
}

export interface RulesDto {
  canSwitch: boolean;
  disabled: string[];
  groups: RuleGroupDto[];
  rulesVersion: string;
}

/** `MessageMeta.rulesOff` (new in the contract): ids that were off when the answer was made; absent when none. */
export function rulesOffOf(meta: unknown): string[] {
  const v = (meta as { rulesOff?: unknown } | null)?.rulesOff;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export function ruleText(t: RuleText | null | undefined, locale: Locale): string {
  if (!t) return "";
  if (typeof t === "string") return t;
  return (locale === "km" ? t.KM || t.EN : t.EN || t.KM) ?? "";
}

/** A save that failed: which rule (null = "turn everything back on") so the panel can say what was rolled back. */
export type SaveError = { ruleId: string | null; at: number };

type State = {
  status: "idle" | "loading" | "ready" | "error";
  data: RulesDto | null;
  /** Ids shown as off right now (optimistic: includes switches whose PATCH is still on its way). */
  disabled: string[];
  /** Load failure: "aiDown" when the AI service (the catalogue's source) is not answering. */
  error: "aiDown" | "other" | null;
  saving: boolean;
  saveError: SaveError | null;
  panelOpen: boolean;
  /** Rule to scroll to, focus and highlight when the panel opens (e.g. "Check with web search" under an answer). */
  focusRule: string | null;
};

let state: State = { status: "idle", data: null, disabled: [], error: null, saving: false, saveError: null, panelOpen: false, focusRule: null };
const subs = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};
const SERVER_STATE: State = state;

export function useRules(): State {
  return useSyncExternalStore(subscribe, () => state, () => SERVER_STATE);
}

let loading: Promise<void> | null = null;

// A fresh read or a PATCH answer usually carries the same catalogue: keep the objects the panel already has, so its
// memoized groups and rows do not render again. (`enabled` is not read anywhere; `disabled` is the switch state.)
const catalogueKey = (d: RulesDto) => JSON.stringify(d.groups, (k, v) => (k === "enabled" ? undefined : v));
function settle(next: RulesDto): RulesDto {
  const cur = state.data;
  return cur && catalogueKey(cur) === catalogueKey(next) ? { ...next, groups: cur.groups } : next;
}
const sameIds = (next: string[]) =>
  next.length === state.disabled.length && next.every((id) => state.disabled.includes(id)) ? state.disabled : next;

/** Loads the list once; `force` re-reads it (opening the panel, Try again). Never throws. */
export function loadRules(force = false): Promise<void> {
  if (loading) return loading;
  if (!force && state.status === "ready") return Promise.resolve();
  if (state.status !== "ready") set({ status: "loading", error: null });
  loading = api
    .get<RulesDto>("/api/rules")
    .then((data) => {
      // A switch still on its way wins over the fresh read; its PATCH answer settles it.
      set({ status: "ready", data: settle(data), disabled: state.saving ? state.disabled : sameIds(data.disabled), error: null });
    })
    .catch((e: unknown) => {
      if (state.status === "ready") return; // keep showing the list we have
      const down = e instanceof ApiError && (e.status === 503 || e.status === 502 || /^AI_/.test(e.code));
      set({ status: "error", error: down ? "aiDown" : "other" });
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

// Switches are sent one PATCH at a time, each carrying the whole wanted list; the last answer is the truth.
let queue: Promise<void> = Promise.resolve();
let confirmed: string[] = [];
let inFlight = 0;

function send(next: string[], ruleId: string | null) {
  if (!state.data) return;
  if (inFlight === 0) confirmed = state.data.disabled;
  inFlight++;
  set({ disabled: next, saving: true, saveError: null });
  queue = queue.then(async () => {
    try {
      const data = await api.patch<RulesDto>("/api/rules", { disabled: next });
      confirmed = data.disabled;
      inFlight--;
      set({ data: settle(data), saving: inFlight > 0, ...(inFlight === 0 ? { disabled: sameIds(data.disabled) } : {}) });
    } catch {
      inFlight--;
      // Roll back to what the server last confirmed; later queued switches start again from there.
      set({
        data: state.data && { ...state.data, disabled: confirmed },
        disabled: confirmed,
        saving: inFlight > 0,
        saveError: { ruleId, at: Date.now() },
      });
    }
  });
}

export function setRuleEnabled(id: string, enabled: boolean) {
  const cur = new Set(state.disabled);
  if (enabled) cur.delete(id);
  else cur.add(id);
  send([...cur], id);
}

export function turnAllRulesOn() {
  send([], null);
}

// The element that opened the panel, so focus returns there when it closes (shield, Settings row, a message's mark).
let opener: HTMLElement | null = null;
export const rulesOpener = () => opener;

/** The web search rule: the panel pins it at the top; it is the one place web search is turned on or off. */
export const WEB_SEARCH_RULE = "quality.web_search";

/**
 * The ids that call for the "rules off" warnings (shield dot, panel banner, mark on answers). Web search off on its own
 * is a preference, shown by its own card only; when other rules are off too, it is listed with them.
 */
export function noticeRulesOff(ids: readonly string[]): string[] {
  return ids.some((id) => id !== WEB_SEARCH_RULE) ? [...ids] : [];
}

/**
 * Opens the rules panel from anywhere. `focusRuleId`: scroll to that rule, focus its switch and highlight it.
 * `from`: where focus goes back on close (defaults to the element that has focus now).
 */
export function openRulesPanel(focusRuleId?: string | HTMLElement | null, from?: HTMLElement | null) {
  // An element as the first argument is the opener (the older call form `openRulesPanel(e.currentTarget)`).
  const focus = typeof focusRuleId === "string" ? focusRuleId : null;
  const el = from ?? (focusRuleId instanceof HTMLElement ? focusRuleId : null);
  opener = el ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  set({ panelOpen: true, focusRule: focus });
  void loadRules(true);
}

export function setRulesPanelOpen(open: boolean) {
  if (open) openRulesPanel();
  else set({ panelOpen: false, focusRule: null });
}

/** The rule the panel is being opened on (read by the dialog's first focus). */
export const rulesFocusTarget = () => state.focusRule;

/** The panel has handled `focusRule`. */
export function clearRulesFocus() {
  if (state.focusRule) set({ focusRule: null });
}

/**
 * Whether a rule is on for this account: true / false, or null while the list has not loaded (or failed). Locked rules
 * are always on. Reading it loads the list once.
 */
export function useRuleEnabled(id: string): boolean | null {
  const s = useRules();
  useEffect(() => {
    void loadRules();
  }, []);
  if (!s.data) return null;
  const rule = s.data.groups.flatMap((g) => g.rules).find((r) => r.id === id);
  if (!rule) return null;
  return rule.locked || !s.disabled.includes(id);
}
