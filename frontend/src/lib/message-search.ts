"use client";

import { useEffect } from "react";
import { api } from "@/lib/api";
import type { ChatSearchHitDto, MessageDto, PageResponse } from "@/types/api";

/* Sidebar search: chat titles and message text in one call, and the jump to a message hit. */

/** GET /api/chats/search (API_CONTRACT): title and message hits in one call, Chat tab only here. */
export const searchChats = (q: string, signal?: AbortSignal) =>
  api.get<PageResponse<ChatSearchHitDto>>(`/api/chats/search?tab=CHAT&size=20&q=${encodeURIComponent(q)}`, signal);

/** The snippet cut at the server's match offsets; falls back to matching the query words when they are missing. */
export function snippetParts(hit: ChatSearchHitDto, q: string): { text: string; hit: boolean }[] {
  const s = hit.snippet ?? "";
  const { matchStart: at, matchLength: len } = hit;
  const parts =
    at == null || len == null || at < 0 || len <= 0 || at + len > s.length
      ? highlightParts(s, q)
      : [
          { text: s.slice(0, at), hit: false },
          { text: s.slice(at, at + len), hit: true },
          { text: s.slice(at + len), hit: false },
        ];
  // The server's snippet is the saved Markdown: markers are removed after the cut, so the offsets stay right.
  return parts.map((p) => ({ ...p, text: plainSnippet(p.text) })).filter((p) => p.text !== "");
}

/** Markdown markers people would read as symbols (bold, code ticks, heading and link syntax) out of a snippet part. */
export function plainSnippet(t: string): string {
  return t
    .replace(/\[([^\]\n]*)\]\([^)\s]*\)/g, "$1")
    .replace(/\*\*|__|`+/g, "")
    .replace(/(^|\n)\s*#{1,6}\s+/g, "$1")
    .replace(/\s*\n\s*/g, " ");
}

/** The link that opens a chat scrolled to one message. */
export const messageHref = (chatId: string, messageId: string) => `/chat/${chatId}?m=${encodeURIComponent(messageId)}`;

/** The snippet cut into plain and matching parts (every word of the query, case-insensitive), for <mark>. */
export function highlightParts(snippet: string, q: string): { text: string; hit: boolean }[] {
  const words = q
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (words.length === 0) return [{ text: snippet, hit: false }];
  const re = new RegExp(`(${words.join("|")})`, "giu");
  return snippet
    .split(re)
    .filter((s) => s !== "")
    .map((text) => ({ text, hit: words.some((w) => new RegExp(`^(?:${w})$`, "iu").test(text)) }));
}

/** The element of one message in the thread: an answer has data-answer-id; a question is the element just before its answer. */
function elementOf(id: string, path: MessageDto[]): HTMLElement | null {
  const answer = document.querySelector<HTMLElement>(`[data-answer-id="${CSS.escape(id)}"]`);
  if (answer) return answer;
  const reply = path.find((m) => m.parentId === id && m.role === "ASSISTANT");
  const replyEl = reply ? document.querySelector<HTMLElement>(`[data-answer-id="${CSS.escape(reply.id)}"]`) : null;
  return (replyEl?.previousElementSibling as HTMLElement | null) ?? null;
}

/**
 * Opened from a message hit (`?m=<messageId>`): once the thread has rendered, scroll that message into view, give it a
 * short highlight and move focus to it, then drop `m` from the address (so a reload does not jump again).
 */
export function useJumpToMessage(path: MessageDto[], ready: boolean) {
  useEffect(() => {
    if (!ready) return;
    const params = new URLSearchParams(window.location.search);
    const id = params.get("m");
    if (!id) return;
    const el = elementOf(id, path);
    params.delete("m");
    const rest = params.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
    el.setAttribute("tabindex", "-1");
    el.focus({ preventScroll: true });
    // A short ring around the message (inline, so no global stylesheet change); not cancelled by a re-render.
    Object.assign(el.style, { outline: "2px solid var(--color-brand-orange-strong)", outlineOffset: "6px", borderRadius: "16px" });
    window.setTimeout(() => Object.assign(el.style, { outline: "", outlineOffset: "", borderRadius: "" }), 2400);
  }, [path, ready]);
}
