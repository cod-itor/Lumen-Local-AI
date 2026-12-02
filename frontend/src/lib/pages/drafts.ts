/**
 * Unsaved page text kept on this device (ticket s1 "Save constants"): key `lumen:page-draft:{userId}:{pageId}`,
 * value `{ baseRevision, title, content, at }`, at most 3 per account. Written before each save request and removed
 * when it succeeds. Every storage call is wrapped: a browser that refuses storage just keeps no draft.
 */

export interface PageDraft {
  baseRevision: number;
  title: string;
  content: string;
  at: number;
}

const PREFIX = "lumen:page-draft:";
const MAX_DRAFTS = 3;
const keyOf = (userId: string, pageId: string) => `${PREFIX}${userId}:${pageId}`;

function keysOf(userId: string | null): string[] {
  const out: string[] = [];
  const start = userId ? `${PREFIX}${userId}:` : PREFIX;
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(start)) out.push(k);
  }
  return out;
}

export function readDraft(userId: string, pageId: string): PageDraft | null {
  try {
    const raw = localStorage.getItem(keyOf(userId, pageId));
    if (!raw) return null;
    const d = JSON.parse(raw) as Partial<PageDraft>;
    if (typeof d.baseRevision !== "number" || typeof d.content !== "string" || typeof d.title !== "string") return null;
    return { baseRevision: d.baseRevision, title: d.title, content: d.content, at: typeof d.at === "number" ? d.at : 0 };
  } catch {
    return null;
  }
}

/** True when the draft is stored. The oldest other draft of this account is dropped to stay at 3. */
export function writeDraft(userId: string, pageId: string, draft: PageDraft): boolean {
  try {
    const key = keyOf(userId, pageId);
    const others = keysOf(userId).filter((k) => k !== key);
    if (others.length >= MAX_DRAFTS) {
      const ages = others.map((k) => {
        try {
          return { k, at: (JSON.parse(localStorage.getItem(k) ?? "{}") as { at?: number }).at ?? 0 };
        } catch {
          return { k, at: 0 };
        }
      });
      ages.sort((a, b) => a.at - b.at);
      for (const { k } of ages.slice(0, others.length - MAX_DRAFTS + 1)) localStorage.removeItem(k);
    }
    localStorage.setItem(key, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

export function removeDraft(userId: string, pageId: string) {
  try {
    localStorage.removeItem(keyOf(userId, pageId));
  } catch {
    // storage blocked: nothing stored
  }
}

/** On logout: every draft of this account (or of every account when no id is known). */
export function clearPageDrafts(userId: string | null) {
  try {
    for (const k of keysOf(userId)) localStorage.removeItem(k);
  } catch {
    // storage blocked: nothing stored
  }
}
