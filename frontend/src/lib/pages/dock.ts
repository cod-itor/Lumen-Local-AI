"use client";

import { useSyncExternalStore } from "react";

/**
 * The page docked beside a chat: `/chat/{chatId}?page={pageId}` (FRONTEND.md §12.2), opened with history.pushState
 * like Settings (lib/settings-modal.ts), so Back closes it and the chat never remounts.
 */

const EVENT = "lumen:docked-page";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function read(): string | null {
  if (typeof window === "undefined") return null;
  const id = new URLSearchParams(window.location.search).get("page");
  return id && UUID.test(id) ? id : null;
}

function subscribe(f: () => void) {
  window.addEventListener("popstate", f);
  window.addEventListener(EVENT, f);
  return () => {
    window.removeEventListener("popstate", f);
    window.removeEventListener(EVENT, f);
  };
}

export function useDockedPageId(): string | null {
  return useSyncExternalStore(subscribe, read, () => null);
}

function urlWith(id: string | null) {
  const u = new URL(window.location.href);
  if (id) u.searchParams.set("page", id);
  else u.searchParams.delete("page");
  return u.pathname + u.search + u.hash;
}

export function openDockedPage(id: string) {
  if (read() === id) return;
  const replace = read() !== null;
  const state = { ...(window.history.state ?? {}), lumenPage: true };
  if (replace) window.history.replaceState(state, "", urlWith(id));
  else window.history.pushState(state, "", urlWith(id));
  window.dispatchEvent(new Event(EVENT));
}

/** Drops `?page=`: steps back when we opened it, else replaces (a stale or shared link). */
export function closeDockedPage() {
  if (read() === null) return;
  if (window.history.state?.lumenPage) window.history.back();
  else {
    window.history.replaceState(window.history.state, "", urlWith(null));
    window.dispatchEvent(new Event(EVENT));
  }
}

/** True at 1200 px and wider: a page can dock beside the chat. */
export function useIsWide(): boolean {
  return useSyncExternalStore(
    (f) => {
      const q = window.matchMedia("(min-width: 1200px)");
      q.addEventListener("change", f);
      return () => q.removeEventListener("change", f);
    },
    () => window.matchMedia("(min-width: 1200px)").matches,
    () => false,
  );
}
