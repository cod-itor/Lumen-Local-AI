"use client";

import { EditAsPageButton } from "@/components/pages/edit-as-page";
import { motion } from "motion/react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icon";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { Markdown, type Unsupported } from "@/components/chat/markdown";
import { api, apiFetch } from "@/lib/api";
import { fileKind } from "@/lib/documents";
import type { ChunkDto, DocumentDto, DocumentTextDto } from "@/types/api";
import { DEMO } from "@/lib/demo/mode";
import { FileBadge } from "./file-badge";
import { DUR, EASE } from "@/lib/motion";


/** A cited passage to show: the chunk (exact offsets) or, without one, the page. `nonce` re-triggers the scroll. */
export type ViewerFocus = {
  chunkId?: string;
  page?: number;
  nonce: number;
  /** All cited passages of this file in one answer (2+): the header steps through them. */
  passages?: { chunkId?: string; page?: number }[];
  index?: number;
};

type Loaded = {
  page: number | null;
  text: string;
  total: number | null;
  hl: [number, number] | null;
  /** Markdown files: the original file, shown formatted (the indexed text has its line breaks folded). */
  source?: string | null;
  /** The cited chunk's text (Markdown view: its passages are marked instead of offsets). */
  chunk?: string | null;
};

/** Content of Figma "Right Panel · File viewer": header + the document's text with the cited passage highlighted. */
export function FileViewer({
  document: doc,
  focus,
  onClose,
}: {
  document: DocumentDto;
  focus: ViewerFocus | null;
  onClose: () => void;
}) {
  const msgs = useMessages().app.documents;
  const [page, setPage] = useState<number>(1);
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const ready = doc.status === "READY";
  // Which cited passage is shown: starts at the clicked one; a new citation click (nonce) starts again from it.
  const [step, setStep] = useState<{ nonce: number; at: number } | null>(null);
  const passages = focus?.passages && focus.passages.length > 1 ? focus.passages : null;
  const at = passages ? (step && step.nonce === focus?.nonce ? step.at : (focus?.index ?? 0)) : 0;
  const current = passages ? { ...passages[at], nonce: focus?.nonce ?? 0 } : focus;

  // Load the cited chunk (its page and offsets), else the requested page.
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    const run = async () => {
      let hl: [number, number] | null = null;
      let p = page;
      let chunkText: string | null = null;
      if (current?.chunkId) {
        const c = await api.get<ChunkDto>(`/api/documents/${doc.id}/chunks/${current.chunkId}`).catch(() => null);
        if (c) {
          p = c.page ?? 1;
          hl = [c.startChar, c.endChar];
          chunkText = c.text;
        }
      } else if (current?.page) p = current.page;
      const q = doc.pages ? `?page=${p}` : "";
      const t = await api.get<DocumentTextDto>(`/api/documents/${doc.id}/text${q}`);
      if (!alive) return;
      // Offsets are code points from the AI service; fall back to a text search if they don't line up.
      if (hl && chunkText && t.text.slice(hl[0], hl[1]) !== chunkText) {
        const i = t.text.indexOf(chunkText.slice(0, 80));
        hl = i >= 0 ? [i, i + chunkText.length] : null;
      }
      // A Markdown file reads as formatted text: headings, lists, tables, bold. The demo keeps no original file; its
      // stored text is the file as uploaded.
      let source: string | null = null;
      if (fileKind(doc) === "md") {
        source = DEMO
          ? t.text
          : await apiFetch(`/api/documents/${doc.id}/file`)
              .then((r) => r.text())
              .catch(() => null);
      }
      if (!alive) return;
      setPage(p);
      setData({ page: t.page, text: t.text, total: t.totalPages ?? doc.pages, hl, source, chunk: chunkText });
      setFailed(false);
    };
    run().catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
    // `page` changes through goTo(); a focus change re-reads the cited chunk.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id, ready, focus?.nonce, at]);

  const goTo = async (p: number) => {
    const t = await api.get<DocumentTextDto>(`/api/documents/${doc.id}/text?page=${p}`).catch(() => null);
    if (!t) return;
    setPage(p);
    setData({ page: t.page, text: t.text, total: t.totalPages ?? doc.pages, hl: null });
  };

  const total = data?.total ?? doc.pages;
  const meta = doc.pages ? format(msgs.meta.pages, { pages: doc.pages }) : null;

  return (
    <>
      <header className="flex shrink-0 items-center gap-[10px] pt-[14px] pr-[14px] pl-4">
        <FileBadge kind={fileKind(doc)} size="md" />
        <div className="flex min-w-0 flex-1 flex-col gap-[2px] whitespace-nowrap">
          <span className="truncate text-[15px] font-semibold text-foreground">{doc.filename}</span>
          {meta && <span className="truncate text-[11.5px] text-muted-foreground">{meta}</span>}
        </div>
        <div className="flex items-center gap-1 self-start pt-px">
          {passages && (
            <span className="mr-1 flex items-center gap-0.5 rounded-full border border-border pr-0.5 pl-2.5">
              <span
                aria-live="polite"
                className="text-[12px] font-medium whitespace-nowrap text-muted-foreground tabular-nums"
              >
                {format(msgs.viewer.passage, { at: at + 1, count: passages.length })}
              </span>
              <ToolButton
                label={msgs.viewer.previousPassage}
                disabled={at <= 0}
                onClick={() => setStep({ nonce: focus?.nonce ?? 0, at: at - 1 })}
              >
                <ChevronLeft size={16} />
              </ToolButton>
              <ToolButton
                label={msgs.viewer.nextPassage}
                disabled={at >= passages.length - 1}
                onClick={() => setStep({ nonce: focus?.nonce ?? 0, at: at + 1 })}
              >
                <ChevronRight size={16} />
              </ToolButton>
            </span>
          )}
          {!passages && total && total > 1 && data && (
            <>
              <ToolButton label={msgs.page.previous} disabled={page <= 1} onClick={() => void goTo(page - 1)}>
                <ChevronLeft size={16} />
              </ToolButton>
              <span
                aria-label={format(msgs.page.of, { page, total })}
                className="text-[12.5px] font-medium text-muted-foreground tabular-nums"
              >
                {page} / {total}
              </span>
              <ToolButton label={msgs.page.next} disabled={page >= total} onClick={() => void goTo(page + 1)}>
                <ChevronRight size={16} />
              </ToolButton>
            </>
          )}
          <EditAsPageButton doc={doc} />
          {/* The demo keeps only the extracted text, not the original file. */}
          {!DEMO && (
            <a
              href={`/api/documents/${doc.id}/file`}
              download={doc.filename}
              aria-label={msgs.viewer.download}
              className="flex size-8 items-center justify-center rounded-2xl text-icon transition-colors hover:bg-accent hover:text-foreground"
            >
              <Icon name="doc-download" size={16} />
            </a>
          )}
          <ToolButton label={msgs.viewer.close} onClick={onClose}>
            <Icon name="doc-x" size={16} />
          </ToolButton>
        </div>
      </header>

      <div className="mx-[14px] mt-[22px] mb-4 min-h-0 flex-1 overflow-y-auto rounded-[18px] bg-foreground/[0.05] [scrollbar-width:thin]">
        {data && !failed && data.source ? (
          <motion.article
            key={`${doc.id}-md`}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: DUR.base, ease: EASE, delay: 0.05 }}
            className="mx-auto my-[22px] w-[min(500px,calc(100%-32px))] bg-white px-9 py-8 text-foreground shadow-soft dark:bg-white/10 [&_mark]:bg-brand-orange/25 [&_mark]:shadow-[inset_3px_0_0_var(--color-brand-orange-strong)] [zoom:0.86]"
          >
            <MarkedMarkdown text={data.source} chunk={data.chunk ?? null} nonce={(focus?.nonce ?? 0) * 100 + at} />
          </motion.article>
        ) : data && !failed ? (
          <motion.article
            key={`${doc.id}-${page}`}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: DUR.base, ease: EASE, delay: 0.05 }}
            className="mx-auto my-[22px] w-[min(500px,calc(100%-32px))] bg-white px-11 py-10 text-[12.5px] leading-5 whitespace-pre-wrap text-foreground-tertiary shadow-soft dark:bg-white/10"
          >
            {data.hl ? (
              <>
                {data.text.slice(0, data.hl[0])}
                <Highlight text={data.text.slice(data.hl[0], data.hl[1])} nonce={(focus?.nonce ?? 0) * 100 + at} />
                {data.text.slice(data.hl[1])}
              </>
            ) : (
              data.text
            )}
          </motion.article>
        ) : (
          <p className="p-10 text-center text-[13px] text-muted-foreground">
            {!ready ? msgs.library.notReady : failed ? msgs.viewer.noPreview : null}
          </p>
        )}
      </div>
    </>
  );
}

function ToolButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <motion.button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      whileTap={{ scale: 0.92 }}
      className="flex size-8 items-center justify-center rounded-2xl text-icon transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
    >
      {children}
    </motion.button>
  );
}

/** Figma "Highlighted Chunk": the cited passage. Scrolls into view + pulses when cited. */
function Highlight({ text, nonce }: { text: string; nonce: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    // Wait a frame so a just-opened panel has laid out before scrolling.
    const raf = requestAnimationFrame(() => ref.current?.scrollIntoView({ behavior: "smooth", block: "center" }));
    return () => cancelAnimationFrame(raf);
  }, [nonce]);
  return (
    <motion.span
      ref={ref}
      key={nonce}
      initial={{ backgroundColor: "rgb(247 174 104 / 0.55)" }}
      animate={{ backgroundColor: "rgb(247 174 104 / 0.22)" }}
      transition={{ duration: 0.9, ease: EASE, delay: 0.2 }}
      className="rounded-[3px] text-foreground [box-decoration-break:clone] shadow-[inset_3px_0_0_var(--color-brand-orange-strong)]"
    >
      {text}
    </motion.span>
  );
}

/**
 * A Markdown file, formatted. The cited chunk cannot be placed by offsets here (they count the indexed text), so its
 * plain runs of text are marked where they appear and the first one is scrolled into view.
 */
function MarkedMarkdown({ text, chunk, nonce }: { text: string; chunk: string | null; nonce: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const marks: Unsupported[] = chunk ? passages(chunk).map((t) => ({ text: t, title: "", kind: "marked" })) : [];
  useEffect(() => {
    if (!chunk) return;
    const raf = requestAnimationFrame(() =>
      ref.current?.querySelector("mark")?.scrollIntoView({ behavior: "smooth", block: "center" }),
    );
    return () => cancelAnimationFrame(raf);
  }, [chunk, nonce]);
  return (
    <div ref={ref}>
      <Markdown text={text} unsupported={marks} />
    </div>
  );
}

/** Plain runs of a chunk (Markdown symbols and line breaks split them), long enough to find in the file. */
function passages(chunk: string): string[] {
  const runs = chunk
    .split(/[\n*_`|#>\[\]]+|(?<=[.!?។])\s+/)
    .map((r) => r.replace(/^\s*(?:[-+]|\d+[.)])\s+/, "").trim())
    .filter((r) => r.length >= 16);
  return [...new Set(runs)].slice(0, 24);
}
