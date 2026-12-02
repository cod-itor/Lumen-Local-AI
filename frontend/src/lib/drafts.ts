/**
 * Unsent composer text per chat, kept on this device only (localStorage `lumen-draft:<key>`). Every call is wrapped:
 * with storage blocked (private window, full disk) drafts simply are not kept.
 */
const PREFIX = "lumen-draft:";
export const DRAFT_MAX = 4000;
// Set on log out: a debounced save still pending while the page unloads must not write a draft back.
let closed = false;

export function loadDraft(key: string): string {
  try {
    return window.localStorage.getItem(PREFIX + key) ?? "";
  } catch {
    return "";
  }
}

export function saveDraft(key: string, text: string) {
  if (closed) return;
  try {
    if (text.trim()) window.localStorage.setItem(PREFIX + key, text.slice(0, DRAFT_MAX));
    else window.localStorage.removeItem(PREFIX + key);
  } catch {
    // storage blocked or full: the draft is not kept
  }
}

export function clearDraft(key: string) {
  saveDraft(key, "");
}

/** Log out: no draft of this account stays on the device. */
export function clearAllDrafts() {
  closed = true;
  try {
    const s = window.localStorage;
    const keys: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k?.startsWith(PREFIX)) keys.push(k);
    }
    keys.forEach((k) => s.removeItem(k));
  } catch {
    // storage blocked: nothing was kept
  }
}
