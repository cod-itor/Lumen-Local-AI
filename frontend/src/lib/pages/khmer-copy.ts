"use client";

import { api, ApiError } from "@/lib/api";
import type { PageDto } from "@/types/api";
import { addPageRow } from "./list-store";
import { flushPage, textOf } from "./store";

/**
 * A Khmer copy of a page (ticket s4 part E, manager correction 1): the page is cut into at most 12 parts at block
 * boundaries, each part goes through `POST /api/pages/{id}/translate { text, target:'KM', preview:true }` (stores
 * nothing, no proposals, no R3), and the result becomes a new page `{title} (Khmer)` with `translationOf`. The first
 * page is never changed. Code blocks are kept as they are.
 */

export const MAX_PARTS = 12;
const PART_CHARS = 2400;

type Block = { text: string; code: boolean };

function blocks(md: string): Block[] {
  const out: Block[] = [];
  let cur: string[] = [];
  let fence: string | null = null;
  const push = (code: boolean) => {
    const t = cur.join("\n").trim();
    if (t) out.push({ text: t, code });
    cur = [];
  };
  for (const line of md.replace(/\r\n?/g, "\n").split("\n")) {
    const f = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (fence) {
      cur.push(line);
      if (f && f[0] === fence[0] && f.length >= fence.length) {
        push(true);
        fence = null;
      }
    } else if (f) {
      push(false);
      fence = f;
      cur.push(line);
    } else if (!line.trim()) push(false);
    else cur.push(line);
  }
  push(!!fence);
  return out;
}

/** Parts to translate (strings) and code kept as is (`{ keep }`), in page order; null when over MAX_PARTS. */
export function khmerParts(md: string): (string | { keep: string })[] | null {
  const out: (string | { keep: string })[] = [];
  let cur = "";
  const flush = () => {
    if (cur) out.push(cur);
    cur = "";
  };
  for (const b of blocks(md)) {
    if (b.code) {
      flush();
      out.push({ keep: b.text });
      continue;
    }
    // A block above the part size is split at sentence ends.
    const pieces = b.text.length <= PART_CHARS ? [b.text] : (b.text.match(/[^.!?។]+[.!?។]*\s*/g) ?? [b.text]).reduce<string[]>((acc, s) => {
      if (acc.length && (acc[acc.length - 1] + s).length <= PART_CHARS) acc[acc.length - 1] += s;
      else acc.push(s);
      return acc;
    }, []);
    for (const p of pieces) {
      if (cur && cur.length + p.length + 2 > PART_CHARS) flush();
      cur = cur ? `${cur}\n\n${p.trim()}` : p.trim();
    }
  }
  flush();
  return out.filter((x) => typeof x === "string").length > MAX_PARTS ? null : out;
}

export type KhmerCopyResult =
  | { ok: true; page: PageDto }
  | { ok: false; code: "tooLong" | "empty" | "translationOff" | "stopped" | "quota" | "failed" };

export async function makeKhmerCopy(
  pageId: string,
  title: string,
  copyTitle: string,
  onProgress: (n: number, total: number) => void,
  signal: AbortSignal,
): Promise<KhmerCopyResult> {
  await flushPage(pageId).catch(() => undefined);
  const md = textOf(pageId);
  if (!md.trim()) return { ok: false, code: "empty" };
  const parts = khmerParts(md);
  if (!parts) return { ok: false, code: "tooLong" };
  const total = parts.filter((p) => typeof p === "string").length;
  const done: string[] = [];
  let n = 0;
  try {
    // The title is translated with the first call so the copy has a Khmer title too.
    const tTitle = title.trim() ? (await api.post<{ text: string }>(`/api/pages/${pageId}/translate`, { text: title.slice(0, 200), target: "KM", preview: true })).text.trim() : "";
    for (const p of parts) {
      if (signal.aborted) return { ok: false, code: "stopped" };
      if (typeof p !== "string") {
        done.push(p.keep);
        continue;
      }
      onProgress(++n, total);
      const r = await api.post<{ text: string }>(`/api/pages/${pageId}/translate`, { text: p, target: "KM", preview: true });
      done.push(r.text.trim());
    }
    if (signal.aborted) return { ok: false, code: "stopped" };
    const name = copyTitle.replace("{title}", tTitle || title).slice(0, 200);
    const page = await api.post<PageDto>("/api/pages", { title: name, content: done.join("\n\n") + "\n", translationOf: pageId });
    addPageRow(page);
    return { ok: true, page };
  } catch (e) {
    const a = e instanceof ApiError ? e : null;
    if (a?.code === "FEATURE_UNAVAILABLE" || a?.status === 503) return { ok: false, code: "translationOff" };
    if (a?.status === 429 && a.code === "QUOTA_EXCEEDED") return { ok: false, code: "quota" };
    if (a?.status === 413) return { ok: false, code: "tooLong" };
    return { ok: false, code: "failed" };
  }
}
