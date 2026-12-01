/**
 * A question typed in the general chat together with attached files: handed to the Documents draft that opens for
 * those files, which sends it as the first message once they are ready (kept in memory only, like
 * `harness/pending.ts`).
 */
const pending = new Map<string, string>();
const keyOf = (ids: string[]) => [...ids].sort().join(",");

export function setDocsQuestion(ids: string[], text: string) {
  if (text.trim()) pending.set(keyOf(ids), text.trim());
}

/** Read without removing (React may run an initializer twice); `clearDocsQuestion` once it was used. */
export function peekDocsQuestion(ids: string[]) {
  return pending.get(keyOf(ids)) ?? null;
}

export function clearDocsQuestion(ids: string[]) {
  pending.delete(keyOf(ids));
}
