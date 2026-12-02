"use client";

import { useSyncExternalStore } from "react";
import { api, ApiError } from "@/lib/api";
import { DOCUMENT_ADDED } from "@/lib/documents";
import type { DocumentDto, PageDto, PageSummaryDto } from "@/types/api";
import { patchPageRow } from "./list-store";

/**
 * "Use as a source in Documents" (owner request): `POST /api/pages/{id}/document` makes, or replaces, a Markdown copy of
 * the page as it is saved now; the copy is ingested like an upload, so it is polled until READY or FAILED (every 2 s,
 * as the Documents tab does after a reload). Kept per page id at module level, so the page menu and the list row agree.
 */

export type CopyFailure = "empty" | "quota" | "off" | "failed" | "indexing" | "tooBig" | "rateLimited" | "generic";
export type CopyState =
  | { phase: "idle" }
  | { phase: "working"; documentId: string | null }
  | { phase: "done"; documentId: string; updated: boolean; copy: NonNullable<PageDto["documentCopy"]> }
  | { phase: "error"; reason: CopyFailure; error: ApiError | null };

const IDLE: CopyState = { phase: "idle" };
const states = new Map<string, CopyState>();
const subs = new Set<() => void>();
const set = (id: string, s: CopyState) => {
  states.set(id, s);
  subs.forEach((f) => f());
};

export function useCopyState(pageId: string): CopyState {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => states.get(pageId) ?? IDLE,
    () => IDLE,
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Copies the page; resolves to the page's new `documentCopy` (null when it failed). */
export async function copyPageToDocuments(page: Pick<PageSummaryDto, "id" | "documentCopy">): Promise<PageDto["documentCopy"]> {
  const id = page.id;
  if ((states.get(id) ?? IDLE).phase === "working") return null;
  const updated = !!page.documentCopy;
  set(id, { phase: "working", documentId: page.documentCopy?.documentId ?? null });
  try {
    let doc = await api.post<DocumentDto>(`/api/pages/${id}/document`, {});
    window.dispatchEvent(new CustomEvent(DOCUMENT_ADDED, { detail: doc }));
    set(id, { phase: "working", documentId: doc.id });
    // Ingest runs on the server; follow it the way the Documents tab does (a few minutes at most for a page).
    for (let i = 0; i < 180 && doc.status !== "READY" && doc.status !== "FAILED"; i++) {
      await sleep(2000);
      doc = (await api.get<DocumentDto>(`/api/documents/${doc.id}`).catch(() => null)) ?? doc;
    }
    window.dispatchEvent(new CustomEvent(DOCUMENT_ADDED, { detail: doc }));
    if (doc.status !== "READY") {
      set(id, { phase: "error", reason: "failed", error: null });
      return null;
    }
    const fresh = await api.get<PageDto>(`/api/pages/${id}`).catch(() => null);
    const copy = fresh?.documentCopy ?? { documentId: doc.id, revision: fresh?.revision ?? 0, upToDate: true };
    patchPageRow(id, { documentCopy: copy });
    set(id, { phase: "done", documentId: doc.id, updated, copy });
    return copy;
  } catch (e) {
    const err = e instanceof ApiError ? e : null;
    const reason: CopyFailure =
      err?.code === "FEATURE_UNAVAILABLE" ? "off"
      : err?.code === "QUOTA_EXCEEDED" ? "quota"
      : err?.code === "VALIDATION_ERROR" ? "empty"
      : err?.status === 409 ? "indexing"
      : err?.status === 413 ? "tooBig"
      : err?.code === "RATE_LIMITED" ? "rateLimited"
      : "generic";
    set(id, { phase: "error", reason, error: err });
    return null;
  }
}

export function clearCopyState(pageId: string) {
  set(pageId, IDLE);
}
