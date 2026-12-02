"use client";

import { api, ApiError } from "@/lib/api";
import type { PageDto, PageResponse } from "@/types/api";
import { addPageRow } from "./list-store";

/**
 * Open an uploaded file as a page (ticket s4 part D). The backend gives the file's text (`GET /api/documents/{id}/
 * page-source`): Markdown with the title taken out and headings shifted so the top level is `##`, or plain TEXT.
 * Plain text becomes literal paragraphs (Markdown characters escaped; a blank line starts a paragraph, a single line
 * break stays a line break). The page is made with `sourceDocumentId` (origin IMPORT); what the file lost is shown once.
 */

interface PageSourceText {
  documentId: string;
  filename: string;
  format: "MARKDOWN" | "TEXT";
  title: string | null;
  text: string;
  lost: string[];
}
type PageRow = { id: string; title: string; sourceDocumentId: string | null; revision: number };

export type ImportResult =
  | { ok: true; page: PageDto; lost: string[] }
  | { ok: false; exists: PageRow }
  | { ok: false; code: "pdf" | "notReady" | "tooLong" | "unreadable" | "unavailable" | "quota" | "failed"; n?: number };

const escapeLine = (l: string) =>
  l
    .replace(/[\\`*_[\]<>|~]/g, (c) => `\\${c}`)
    .replace(/^(\s*)([#>+-])/, "$1\\$2")
    .replace(/^(\s*\d+)([.)])/, "$1\\$2");

export function textToMarkdown(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((p) => p.split("\n").filter((l) => l.trim()).map(escapeLine).join("\\\n"))
    .filter((p) => p.trim())
    .join("\n\n");
}

const baseName = (f: string) => f.replace(/\.[^.]+$/, "").trim() || f;

/** Lost-part notices per new page id, shown once by the page. */
const lostByPage = new Map<string, string[]>();
export const takeImportLost = (pageId: string): string[] | null => {
  const l = lostByPage.get(pageId) ?? null;
  lostByPage.delete(pageId);
  return l;
};

/** A page already made from this file (the newest), or null. */
export async function pageFromFile(documentId: string): Promise<PageRow | null> {
  const list = await api.get<PageResponse<PageRow>>(`/api/pages?origin=IMPORT&size=100`).catch(() => null);
  return list?.items.find((p) => p.sourceDocumentId === documentId) ?? null;
}

export async function openFileAsPage(documentId: string, opts: { chatId?: string | null; again?: boolean } = {}): Promise<ImportResult> {
  if (!opts.again) {
    const old = await pageFromFile(documentId);
    if (old) return { ok: false, exists: old };
  }
  let src: PageSourceText;
  try {
    src = await api.get<PageSourceText>(`/api/documents/${documentId}/page-source`);
  } catch (e) {
    const a = e instanceof ApiError ? e : null;
    if (a?.status === 415) return { ok: false, code: /pdf/i.test(a.message) ? "pdf" : "unreadable" };
    if (a?.status === 409) return { ok: false, code: "notReady" };
    if (a?.status === 413) return { ok: false, code: "tooLong", n: typeof a.details?.maxBytes === "number" ? Math.round(a.details.maxBytes / 6) : undefined };
    if (a?.status === 503) return { ok: false, code: "unavailable" };
    return { ok: false, code: "failed" };
  }
  const content = src.format === "TEXT" ? textToMarkdown(src.text) : src.text;
  const title = (src.title?.trim() || baseName(src.filename)).slice(0, 200);
  try {
    const page = await api.post<PageDto>("/api/pages", { title, content, sourceDocumentId: documentId, ...(opts.chatId ? { chatId: opts.chatId } : {}) });
    addPageRow(page);
    if (src.lost.length) lostByPage.set(page.id, src.lost);
    return { ok: true, page, lost: src.lost };
  } catch (e) {
    const a = e instanceof ApiError ? e : null;
    if (a?.status === 429 && a.code === "QUOTA_EXCEEDED") return { ok: false, code: "quota" };
    if (a?.status === 413) return { ok: false, code: "tooLong" };
    if (a?.status === 415) return { ok: false, code: "pdf" };
    return { ok: false, code: "failed" };
  }
}
