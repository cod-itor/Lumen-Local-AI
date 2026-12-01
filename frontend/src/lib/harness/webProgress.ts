import type { WebStatus } from "@/types/api";

/**
 * What the live web-search view knows about the current turn, built only from `status.web` events (ticket "Live
 * web-search view"): the real search words, the results that will be read and each page's state. Nothing invented.
 */
export type WebResult = { title: string; domain: string };
export type WebPageState = "OPENING" | "READ" | "SKIPPED";
export type WebProgress = {
  query: string | null;
  results: WebResult[];
  /** Page states by index in `results`. */
  pages: Record<number, WebResult & { state: WebPageState }>;
  /** Indexes in the order their pages started (pages are read in parallel on the server). */
  opened: number[];
  /** Pages the server will read (`page.total`), else the number of results. */
  total: number;
  /** The first answer text arrived: the view folds away and does not come back in this turn. */
  answered: boolean;
};

export const MAX_RESULTS = 8;
const MAX_TITLE = 120;

/** Untrusted web text, as plain text: control characters removed, length capped (the server caps it too). */
function clean(s: unknown, max: number): string {
  return typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/** A host name only: anything after a slash, a colon or whitespace is dropped. */
function host(s: unknown): string {
  return clean(s, 120).toLowerCase().split(/[\s/:?#]/)[0].replace(/^www\./, "").slice(0, 80);
}

const STATES = new Set<WebPageState>(["OPENING", "READ", "SKIPPED"]);

export function mergeWeb(prev: WebProgress | null, w: WebStatus): WebProgress {
  const next: WebProgress = prev
    ? { ...prev, pages: { ...prev.pages }, opened: [...prev.opened] }
    : { query: null, results: [], pages: {}, opened: [], total: 0, answered: false };
  const query = clean(w.query, 200);
  if (query) next.query = query;
  if (Array.isArray(w.results)) {
    next.results = w.results
      .slice(0, MAX_RESULTS)
      .map((r) => ({ title: clean(r?.title, MAX_TITLE), domain: host(r?.domain) }))
      .filter((r) => r.title || r.domain);
    next.total = Math.max(next.total, next.results.length);
  }
  const p = w.page;
  if (p && Number.isInteger(p.index) && p.index >= 0 && p.index < MAX_RESULTS && STATES.has(p.state)) {
    const known = next.results[p.index];
    next.pages[p.index] = {
      title: clean(p.title, MAX_TITLE) || known?.title || "",
      domain: host(p.domain) || known?.domain || "",
      state: p.state,
    };
    if (!next.opened.includes(p.index)) next.opened.push(p.index);
    if (Number.isInteger(p.total) && p.total > 0) next.total = Math.min(MAX_RESULTS, p.total);
  }
  return next;
}

/** true when there is something real to show. */
export const hasWebData = (w: WebProgress | null) => !!w && (!!w.query || w.results.length > 0 || w.opened.length > 0);
