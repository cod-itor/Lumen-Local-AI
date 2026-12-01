"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * Whether the chat's sources card is open in the side panel (desktop). Open by default; closing it is remembered on
 * this device. Blocked storage falls back to an in-memory value for this tab.
 */
const KEY = "lumen-sources-panel";
const listeners = new Set<() => void>();
let memory: boolean | null = null;

function read(): boolean {
  try {
    const v = window.localStorage.getItem(KEY);
    if (v !== null) return v !== "closed";
  } catch {
    // storage blocked
  }
  return memory ?? true;
}

function write(open: boolean) {
  memory = open;
  try {
    if (open) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, "closed");
  } catch {
    // storage blocked: the in-memory value is used
  }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => e.key === KEY && l();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener("storage", onStorage);
  };
}

export function useSourcesPanelOpen(): [boolean, (open: boolean) => void] {
  const open = useSyncExternalStore(subscribe, read, () => true);
  return [open, useCallback((v: boolean) => write(v), [])];
}
