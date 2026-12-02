import { clearAllDrafts } from "@/lib/drafts";
import { clearPageDrafts } from "@/lib/pages/drafts";

/** GET /api/users/me/usage (ticket 11; API_CONTRACT §6.1). */
export type UsageDto = {
  storageBytes: number;
  storageLimitBytes: number;
  chats: number;
  documents: number;
  images: number;
  pages: number;
  learningPaths: number;
};

export const EXPORT_PATH = "/api/users/me/export";

/** Choices this device keeps for the signed-in person (panel widths, the sources card, the docked page). */
const PANEL_KEYS = ["lumen-sources-panel", "lumen:chat-width", "lumen:docked-page", "lumen:sidebar-width", "lumen:reading"];

/**
 * After the account is deleted: nothing of it stays on this device (drafts, page drafts, panel choices). The app
 * language and theme stay: they belong to the device, not the account.
 */
export function clearAccountLocalData(userId: string | null) {
  clearPageDrafts(userId);
  clearAllDrafts();
  try {
    for (const k of PANEL_KEYS) window.localStorage.removeItem(k);
  } catch {
    // storage blocked: nothing stored
  }
}

export function formatBytes(n: number, locale: string): string {
  const units = ["B", "KB", "MB", "GB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = i === 0 || v >= 10 ? 0 : 1;
  return `${v.toLocaleString(locale, { maximumFractionDigits: digits })} ${units[i]}`;
}

/** Whole minutes to wait, from a 429's `retryAfterSeconds` (at least 1). */
export const minutesOf = (seconds: unknown) => Math.max(1, Math.ceil((Number(seconds) || 60) / 60));
