import type { MessageDto } from "@/types/api";

/**
 * "Continue" on a cut-off answer (finishReason LENGTH, or a stopped answer): the harness writes only the rest, as a new
 * assistant message after a user "continue". The data stays two messages; the thread, Copy and the exports show them as
 * one answer. Only an exact "continue" right after a cut answer joins (a longer request stays its own turn).
 */
export const isCutAnswer = (m: MessageDto | undefined): m is MessageDto =>
  !!m && m.role === "ASSISTANT" && (m.meta.finishReason === "LENGTH" || m.status === "STOPPED");

export const isContinueAsk = (m: MessageDto | undefined): m is MessageDto =>
  !!m && m.role === "USER" && /^continue[.!]?$/i.test(m.content.trim());

export type Continuations = {
  /** Messages not drawn on their own: the "continue" asks and the earlier parts of a joined answer. */
  hidden: ReadonlySet<string>;
  /** For the last part of a joined answer: its earlier parts, oldest first. */
  earlierOf: ReadonlyMap<string, MessageDto[]>;
};

export function joinContinuations(path: MessageDto[]): Continuations {
  const hidden = new Set<string>();
  const earlierOf = new Map<string, MessageDto[]>();
  for (let i = 1; i < path.length - 1; i++) {
    const prev = path[i - 1];
    const ask = path[i];
    const next = path[i + 1];
    if (!isContinueAsk(ask) || !isCutAnswer(prev) || next.role !== "ASSISTANT") continue;
    hidden.add(ask.id);
    hidden.add(prev.id);
    earlierOf.set(next.id, [...(earlierOf.get(prev.id) ?? []), prev]);
    earlierOf.delete(prev.id);
  }
  return { hidden, earlierOf };
}

/**
 * The joined answer text, parts in order. A part cut in the middle of a sentence goes on with a space; otherwise a
 * blank line separates the parts.
 */
export function joinedText(parts: string[]): string {
  const kept = parts.map((p) => p.trim()).filter(Boolean);
  return kept.reduce((acc, p) => {
    if (!acc) return p;
    // The rest starts a new block (list item, heading, table row, code fence): a new line keeps a list or table whole.
    if (/^([-*+]\s|\d+[.)]\s|#|\||```|~~~)/.test(p)) return `${acc}\n${p}`;
    return /[.!?:;。។)\]"'”*`|]$/.test(acc) ? `${acc}\n\n${p}` : `${acc} ${p}`;
  }, "");
}
