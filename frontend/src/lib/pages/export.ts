"use client";

import { apiFetch, ApiError } from "@/lib/api";
import { flushPage, pageStateNow, textOf } from "./store";

/**
 * Download and print (ticket s4 part C). Every action saves first. A download fetches the saved page from
 * `GET /api/pages/{id}/export` and hands it to the browser as a file (no iframe). When the save failed, Markdown
 * and print use the text on screen instead (`unsaved: true`, the menu says so); Word needs the saved page.
 */

export type ExportResult = { ok: true; unsaved: boolean } | { ok: false; code: "wordUnavailable" | "failed" | "notSaved" };

const saved = (id: string) => {
  const s = pageStateNow(id);
  return !!s && !s.dirty && (s.status === "saved" || s.status === "idle");
};

/** `filename*=UTF-8''…` first, then `filename="…"`, else the page title. */
function fileName(header: string | null, fallback: string): string {
  const star = header?.match(/filename\*\s*=\s*UTF-8''([^;]+)/i)?.[1];
  if (star) {
    try {
      return decodeURIComponent(star.trim());
    } catch {
      // fall through
    }
  }
  return header?.match(/filename\s*=\s*"([^"]+)"/i)?.[1] ?? fallback;
}

function hand(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** A file name from the title (letters, digits, Khmer, spaces, dashes), never empty. */
export function safeName(title: string, ext: string) {
  const base = title.replace(/[^\p{L}\p{M}\p{N} _-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "page";
  return `${base}.${ext}`;
}

/** The page as Markdown with its title as the first heading (Copy as Markdown, and the unsaved fallback). */
export function pageMarkdown(id: string, title: string) {
  return `# ${title}\n\n${textOf(id).trim()}\n`;
}

export async function downloadPage(id: string, format: "md" | "docx", title: string): Promise<ExportResult> {
  await flushPage(id).catch(() => undefined);
  if (!saved(id)) {
    if (format === "docx") return { ok: false, code: "notSaved" };
    hand(new Blob([pageMarkdown(id, title)], { type: "text/markdown;charset=utf-8" }), safeName(title, "md"));
    return { ok: true, unsaved: true };
  }
  try {
    const res = await apiFetch(`/api/pages/${id}/export?format=${format}`, {}, false, true);
    hand(await res.blob(), fileName(res.headers.get("content-disposition"), safeName(title, format)));
    return { ok: true, unsaved: false };
  } catch (e) {
    if (format === "docx" && e instanceof ApiError && (e.status === 503 || e.code === "AI_SERVICE_UNAVAILABLE")) {
      return { ok: false, code: "wordUnavailable" };
    }
    return { ok: false, code: "failed" };
  }
}

/** Print / Save as PDF: the editor's own print view (the text on screen; it is saved first when it can be). */
export async function printPage(id: string, title: string, print: (title: string) => void): Promise<{ unsaved: boolean }> {
  await flushPage(id).catch(() => undefined);
  const unsaved = !saved(id);
  print(title);
  return { unsaved };
}
