"use client";

import { motion } from "motion/react";
import { Check } from "lucide-react";
import { Icon } from "@/components/icon";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import type { SourceDto } from "@/types/api";

/** The cited passages of one file, in source-number order. */
export type CitedFile = { key: string; title: string; sources: SourceDto[] };

/** Groups an answer's cited document sources by file (one chip per file, not per passage). */
export function citedFiles(sources: SourceDto[]): CitedFile[] {
  const files: CitedFile[] = [];
  for (const s of [...sources].sort((a, b) => a.n - b.n)) {
    const key = s.documentId ?? s.title;
    const f = files.find((x) => x.key === key);
    if (f) f.sources.push(s);
    else files.push({ key, title: s.title, sources: [s] });
  }
  return files;
}

/** Screen-reader names of the inline markers: "Source 1: notes.md, passage 2" (the passage only when a file has several). */
export function markerLabels(
  files: CitedFile[],
  all: SourceDto[],
  t: { marker: string; markerPassage: string },
): Record<number, string> {
  const out: Record<number, string> = {};
  for (const s of all) out[s.n] = format(t.marker, { n: s.n, file: s.title });
  for (const f of files) {
    f.sources.forEach((s, i) => {
      out[s.n] =
        f.sources.length > 1
          ? format(t.markerPassage, { n: s.n, file: f.title, at: i + 1 })
          : format(t.marker, { n: s.n, file: f.title });
    });
  }
  return out;
}

/** "very-long-file-name.md" → the stem truncates, the extension stays visible. */
function FileName({ name }: { name: string }) {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 6 ? name.slice(dot) : "";
  const stem = ext ? name.slice(0, dot) : name;
  return (
    <span className="flex min-w-0 text-[12.5px] font-medium whitespace-nowrap">
      <span className="truncate">{stem}</span>
      {ext && <span className="shrink-0">{ext}</span>}
    </span>
  );
}

/**
 * Under a Documents answer: one quiet chip per cited file (a count when several passages were used) and, when every
 * sentence was checked, a small check at the end of the row as in the general chat.
 */
export function DocCitations({
  files,
  checked,
  onOpen,
}: {
  files: CitedFile[];
  checked: boolean;
  onOpen: (file: CitedFile) => void;
}) {
  const m = useMessages().app.chat.live;
  const t = m.cite;
  return (
    <div className="flex max-w-full flex-wrap items-center gap-1.5" role="group" aria-label={t.files}>
      {files.map((f) => {
        const count = f.sources.length;
        return (
          <motion.button
            key={f.key}
            type="button"
            whileTap={{ scale: 0.97 }}
            onClick={() => onOpen(f)}
            title={f.title}
            aria-label={count > 1 ? format(t.openMany, { file: f.title, count }) : format(t.open, { file: f.title })}
            className="flex h-[28px] max-w-[min(260px,100%)] items-center gap-1.5 rounded-full border border-border px-2.5 text-foreground transition-colors hover:border-brand-orange-line hover:bg-accent focus-visible:border-brand-orange-line focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-orange-strong"
          >
            <Icon name="doc-file-sm" size={13} className="shrink-0 text-icon" />
            <FileName name={f.title} />
            {count > 1 && (
              <span className="shrink-0 text-[11.5px] text-muted-foreground tabular-nums">
                · {format(t.passages, { count })}
              </span>
            )}
          </motion.button>
        );
      })}
      {checked && (
        <span className="flex items-center gap-1 px-1 text-[12px] font-medium text-subtle" title={m.grounding.GROUNDED}>
          <Check size={13} strokeWidth={2.4} className="text-success-foreground" aria-hidden />
          <span className="sr-only">{m.grounding.GROUNDED}</span>
        </span>
      )}
    </div>
  );
}
