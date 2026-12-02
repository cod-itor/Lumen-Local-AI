import { citedSources } from "@/lib/citations";
import { joinContinuations, joinedText } from "@/lib/continuation";
import type { ChatDto, MessageDto, SourceDto } from "@/types/api";
import { sourceHref } from "@/lib/source-url";

/**
 * A chat as a file (pure functions). Only the visible branch is exported. Model text goes in as plain text, never as
 * HTML. Headings use the person's app language (`ExportLabels`).
 */
export type ExportLabels = {
  you: string;
  lumen: string;
  sources: string;
  /** "Exported {date}" */
  exported: string;
  /** "{tps} tok/s · {ms} ms to first word" */
  speed: string;
  /** "p. {page}" */
  page: string;
};

/** The sources an answer cites (numbers match its [n] markers). */
export function answerSources(msg: MessageDto): SourceDto[] {
  return citedSources(msg.meta.sources ?? [], msg.meta.grounding).sort((a, b) => a.n - b.n);
}

/**
 * The messages as they read: a "Continue" answer joined to the cut-off answer it finishes (the "continue" ask is left
 * out). `text` is the whole answer, `sources` every source its parts cite (one per number).
 */
export function readableMessages(path: MessageDto[]): { msg: MessageDto; text: string; sources: SourceDto[] }[] {
  const { hidden, earlierOf } = joinContinuations(path);
  return path
    .filter((m) => !hidden.has(m.id))
    .map((msg) => {
      const parts = [...(earlierOf.get(msg.id) ?? []), msg];
      if (msg.role === "USER") return { msg, text: msg.content.trim(), sources: [] };
      const byN = new Map<number, SourceDto>();
      for (const part of parts) for (const src of answerSources(part)) if (!byN.has(src.n)) byN.set(src.n, src);
      return { msg, text: joinedText(parts.map((x) => x.content)), sources: [...byN.values()].sort((a, b) => a.n - b.n) };
    });
}

const fill = (t: string, vars: Record<string, string | number>) => t.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));
const day = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : iso);

/** Answer headings go one level down ("## Key points" → "### Key points"): "## You" / "## Lumen" stay on top. */
export function demoteHeadings(md: string): string {
  let fence: string | null = null;
  return md
    .split("\n")
    .map((line) => {
      const f = /^\s*(`{3,}|~{3,})/.exec(line);
      if (f) {
        if (!fence) fence = f[1][0];
        else if (f[1][0] === fence) fence = null;
        return line;
      }
      return fence ? line : line.replace(/^(#{1,5})(?=\s)/, "$1#");
    })
    .join("\n");
}

/** One line per source: "1. Title — site — url — date" (documents: "— p. 3"). */
export function sourceLine(s: SourceDto, labels: Pick<ExportLabels, "page">): string {
  // An engine redirect (lib/source-url) is never written as an address: the title only.
  const href = sourceHref(s.url);
  const parts = [s.title?.trim() || s.siteName || href || "?"];
  if (s.siteName && s.siteName !== parts[0]) parts.push(s.siteName);
  if (s.kind === "DOC" && s.page) parts.push(fill(labels.page, { page: s.page }));
  if (href) parts.push(`<${href}>`);
  if (s.publishedAt) parts.push(day(s.publishedAt));
  return `${s.n}. ${parts.join(" — ")}`;
}

/** Markdown: title and date, then "## You" / "## Lumen (model)" with the text, and each answer's cited sources. */
export function chatToMarkdown(
  chat: Pick<ChatDto, "title" | "createdAt">,
  path: MessageDto[],
  labels: ExportLabels,
  options: { speed?: boolean; now?: Date } = {},
): string {
  const now = options.now ?? new Date();
  const out: string[] = [`# ${chat.title.replace(/\s+/g, " ").trim()}`, "", `_${fill(labels.exported, { date: now.toISOString().slice(0, 10) })}_`, ""];
  for (const { msg, text, sources } of readableMessages(path)) {
    if (msg.role === "USER") {
      out.push(`## ${labels.you}`, "", text, "");
      continue;
    }
    out.push(`## ${msg.meta.model ? `${labels.lumen} (${msg.meta.model})` : labels.lumen}`, "", demoteHeadings(text), "");
    if (sources.length) {
      out.push(`**${labels.sources}**`, "", ...sources.map((s) => sourceLine(s, labels)), "");
    }
    const st = msg.meta.stats;
    if (options.speed && st?.tokensPerSec != null) {
      out.push(`_${fill(labels.speed, { tps: Math.round(st.tokensPerSec), ms: st.ttftMs ?? "–" })}_`, "");
    }
  }
  return `${out.join("\n").trimEnd()}\n`;
}

/** JSON: the chat and the visible branch exactly as the API sent them. */
export function chatToJson(chat: ChatDto, path: MessageDto[], now = new Date()): string {
  return `${JSON.stringify({ exportedAt: now.toISOString(), chat, messages: path }, null, 2)}\n`;
}

/** "My chat: about cells?" → "My-chat-about-cells-2026-12-02.md" (Khmer letters are kept). */
export function exportFileName(title: string, ext: string, now = new Date()): string {
  const safe =
    title
      .normalize("NFC")
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/, "") || "chat";
  const d = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return `${safe}-${d}.${ext}`;
}

/**
 * Light clean-up for printing plain text: Markdown markers people would see as symbols (bold, headings, link syntax)
 * are removed; the words stay. The result is still set as text, never parsed as HTML.
 */
export function plainForPrint(md: string): string {
  return md
    .split("\n")
    .filter((l) => !/^\s*(```|~~~)/.test(l))
    .map((l) =>
      l
        .replace(/^(\s*)#{1,6}\s+/, "$1")
        .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_, a: string | undefined, b: string | undefined) => a ?? b ?? "")
        .replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)\*(?![*\w])/g, "$1$2")
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1 ($2)")
        .replace(/^(\s*)[-*+]\s+/, "$1• "),
    )
    .join("\n");
}
