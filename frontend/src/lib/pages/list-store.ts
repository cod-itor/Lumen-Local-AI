"use client";

import { useSyncExternalStore } from "react";
import { api } from "@/lib/api";
import type { PageLimits, PageOrigin, PageResponse, PageSummaryDto } from "@/types/api";

/**
 * The /pages list (GET /api/pages, newest edit first, 30 per request). Module-level so the rows, the search and the
 * scroll position are still there after opening a page and coming Back, and so a rename or delete in the open page
 * updates the list at once.
 */

const SIZE = 30;

/** The list's filter (owner request): AI-written pages are origin CHAT and MESSAGE; the rest are the person's own. */
export type PagesFilter = "all" | "lumen" | "mine";
const ORIGINS: Record<PagesFilter, PageOrigin[] | null> = { all: null, lumen: ["CHAT", "MESSAGE"], mine: ["BLANK", "IMPORT", "COPY", "TRANSLATION"] };
export const isLumenPage = (p: Pick<PageSummaryDto, "origin">) => p.origin === "CHAT" || p.origin === "MESSAGE";

type ListState = {
  status: "idle" | "loading" | "ready" | "error";
  filter: PagesFilter;
  items: PageSummaryDto[];
  q: string;
  page: number;
  totalItems: number;
  totalPages: number;
  loadingMore: boolean;
  /** All pages of the account (no search), for the "New page" limit. */
  total: number | null;
  limits: PageLimits | null;
  scrollTop: number;
};

let state: ListState = {
  status: "idle",
  filter: "all",
  items: [],
  q: "",
  page: 0,
  totalItems: 0,
  totalPages: 0,
  loadingMore: false,
  total: null,
  limits: null,
  scrollTop: 0,
};
const SERVER: ListState = state;
const subs = new Set<() => void>();
const set = (patch: Partial<ListState>) => {
  state = { ...state, ...patch };
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

export function usePagesList(): ListState {
  return useSyncExternalStore(subscribe, () => state, () => SERVER);
}

let seq = 0;
/**
 * Pages removed in this tab. A list read that was answered before the DELETE finished would bring the row back, so
 * these ids are left out of every later read (ids are never reused).
 */
const gone = new Set<string>();
const live = (res: PageResponse<PageSummaryDto>) => {
  const items = res.items.filter((p) => !gone.has(p.id));
  return { items, dropped: res.items.length - items.length };
};
const url = (q: string, page: number) => {
  const origins = ORIGINS[state.filter];
  return `/api/pages?q=${encodeURIComponent(q)}&page=${page}&size=${SIZE}${origins ? `&origin=${origins.join(",")}` : ""}`;
};

/** Switches the filter and reads the first page again. */
export function setPagesFilter(filter: PagesFilter) {
  if (state.filter === filter) return;
  set({ filter, items: [], status: "loading" });
  void loadPages(state.q, true);
}
const matches = (row: PageSummaryDto) => !ORIGINS[state.filter] || ORIGINS[state.filter]!.includes(row.origin);

/** First page for a search (`force` re-reads even when the same search is already shown). */
export async function loadPages(q: string, force = false) {
  if (!force && state.status === "ready" && state.q === q) return;
  const mine = ++seq;
  set({ status: state.q === q && state.items.length ? state.status : "loading", q });
  try {
    const [res, limits] = await Promise.all([
      api.get<PageResponse<PageSummaryDto>>(url(q, 0)),
      state.limits ? Promise.resolve(state.limits) : api.get<PageLimits>("/api/pages/limits").catch(() => null),
    ]);
    if (mine !== seq) return;
    const { items, dropped } = live(res);
    set({
      status: "ready",
      items,
      page: 0,
      totalItems: res.totalItems - dropped,
      totalPages: res.totalPages,
      limits,
      ...(q === "" && state.filter === "all" ? { total: res.totalItems - dropped } : {}),
    });
  } catch {
    if (mine === seq) set({ status: "error" });
  }
}

export async function loadMorePages() {
  if (state.loadingMore || state.page + 1 >= state.totalPages) return;
  const mine = seq;
  set({ loadingMore: true });
  try {
    const res = await api.get<PageResponse<PageSummaryDto>>(url(state.q, state.page + 1));
    if (mine !== seq) return;
    const seen = new Set(state.items.map((p) => p.id));
    set({
      items: [...state.items, ...live(res).items.filter((p) => !seen.has(p.id))],
      page: res.page,
      totalItems: res.totalItems,
      totalPages: res.totalPages,
      loadingMore: false,
    });
  } catch {
    set({ loadingMore: false });
  }
}

/** A page changed elsewhere in this tab (rename, save): update its row and move it to the top. */
export function patchPageRow(id: string, patch: Partial<PageSummaryDto>) {
  const row = state.items.find((p) => p.id === id);
  if (!row) return;
  const next = { ...row, ...patch };
  set({ items: patch.updatedAt ? [next, ...state.items.filter((p) => p.id !== id)] : state.items.map((p) => (p.id === id ? next : p)) });
}

export function addPageRow(row: PageSummaryDto) {
  gone.delete(row.id);
  if (!matches(row) || (state.q && !row.title.toLowerCase().includes(state.q.toLowerCase()))) {
    if (state.total !== null) set({ total: state.total + 1 });
    return;
  }
  set({
    items: [row, ...state.items.filter((p) => p.id !== row.id)],
    totalItems: state.totalItems + 1,
    total: state.total === null ? null : state.total + 1,
  });
}

export function removePageRow(id: string) {
  gone.add(id);
  if (!state.items.some((p) => p.id === id)) {
    if (state.total !== null) set({ total: Math.max(0, state.total - 1) });
    return;
  }
  set({
    items: state.items.filter((p) => p.id !== id),
    totalItems: Math.max(0, state.totalItems - 1),
    total: state.total === null ? null : Math.max(0, state.total - 1),
  });
}

export function rememberListScroll(top: number) {
  state = { ...state, scrollTop: top };
}
