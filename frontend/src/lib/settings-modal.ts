"use client";

import { useSyncExternalStore } from "react";

/**
 * Settings is a dialog over the app (owner: "no need to make a new page for it; just a modal"), so the shell never
 * remounts. The open section lives in the address (`?settings=<section>`): reload keeps it, a link can open it, and
 * Back closes the dialog. `/settings` and `/settings/models` redirect here.
 */
export const SETTINGS_SECTIONS = ["account", "models", "manage-models", "language", "personalize", "appearance", "privacy", "about"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
/** "menu": opened without a section (a phone shows the section list first; a wide screen shows Account). */
export type SettingsView = SettingsSection | "menu";

const PARAM = "settings";
const EVENT = "lumen:settings";

function read(): SettingsView | null {
  if (typeof window === "undefined") return null;
  const v = new URLSearchParams(window.location.search).get(PARAM);
  if (v === null) return null;
  return (SETTINGS_SECTIONS as readonly string[]).includes(v) ? (v as SettingsSection) : "menu";
}

function urlWith(view: SettingsView | null) {
  const u = new URL(window.location.href);
  if (view) u.searchParams.set(PARAM, view);
  else u.searchParams.delete(PARAM);
  return `${u.pathname}${u.search}${u.hash}`;
}

const subscribe = (f: () => void) => {
  window.addEventListener("popstate", f);
  window.addEventListener(EVENT, f);
  return () => {
    window.removeEventListener("popstate", f);
    window.removeEventListener(EVENT, f);
  };
};

const notify = () => window.dispatchEvent(new Event(EVENT));

/** The open Settings view, or null when the dialog is closed. */
export function useSettingsView(): SettingsView | null {
  return useSyncExternalStore(subscribe, read, () => null);
}

// The control that opened the dialog, so focus returns there when it closes.
let opener: HTMLElement | null = null;
export const settingsOpener = () => (opener?.isConnected ? opener : null);

/** Opens Settings (a history entry of its own, so Back closes it). Already open: switches the section. */
export function openSettings(section?: SettingsSection, from?: HTMLElement | null) {
  const next: SettingsView = section ?? "menu";
  if (read() !== null) {
    showSettingsSection(next);
    return;
  }
  opener = from ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  // Keep Next's own history state so its router still owns the entry; mark ours to know Back is safe.
  window.history.pushState({ ...(window.history.state ?? {}), lumenSettings: true }, "", urlWith(next));
  notify();
}

/** Switches the section inside the open dialog (no new history entry). */
export function showSettingsSection(view: SettingsView) {
  window.history.replaceState(window.history.state, "", urlWith(view));
  notify();
}

/** Closes Settings: steps back when we opened it (so Forward/Back stay sensible), else just drops the parameter. */
export function closeSettings() {
  if (read() === null) return;
  if (window.history.state?.lumenSettings) window.history.back();
  else {
    window.history.replaceState(window.history.state, "", urlWith(null));
    notify();
  }
}
