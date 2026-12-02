"use client";

import { useSyncExternalStore } from "react";
import type { HarnessTurnRequest } from "@/types/api";
import { pageLinkFields } from "./actions";
import { flushPage } from "./store";

/**
 * Composer chip while a page is docked (UI decision 2): "Editing {title}" sends `page {mode:'EDIT', pageId}`, the
 * "Just chat" switch sends `page {mode:'AUTO', pageId}`. Kept per page id for this tab only.
 */
/** EDIT mode and the chip (switch off here if it misbehaves; the chat then never sends `page`). */
export const PAGE_MODE_ON = true;

const justChat = new Set<string>();
const subs = new Set<() => void>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function useJustChat(pageId: string): boolean {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => justChat.has(pageId),
    () => false,
  );
}

export function setJustChat(pageId: string, on: boolean) {
  if (on) justChat.add(pageId);
  else justChat.delete(pageId);
  subs.forEach((f) => f());
}

/**
 * The `page` field of a chat turn: set only while a page is docked; a request that already has one keeps it. EDIT
 * saves the page first (the server reads the saved text) and sends where the caret is and whether text is selected.
 */
export async function withPageMode<T extends Partial<HarnessTurnRequest>>(req: T): Promise<T> {
  if (!PAGE_MODE_ON || req.page || typeof window === "undefined") return req;
  const pageId = new URLSearchParams(window.location.search).get("page");
  if (!pageId || !UUID.test(pageId)) return req;
  if (justChat.has(pageId)) return { ...req, page: { mode: "AUTO", pageId } };
  await flushPage(pageId).catch(() => undefined);
  const at = pageLinkFields(pageId);
  const where = at ? { hasSelection: at.hasSelection, ...(at.cursorSection !== null ? { cursorSection: at.cursorSection } : {}) } : {};
  return { ...req, page: { mode: "EDIT", pageId, ...where } };
}
