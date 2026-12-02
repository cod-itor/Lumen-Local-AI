/**
 * Pages editor shapes (plan §3.3 / §3.10). Kept free of the editor library so any file may import them; the library
 * itself is imported only by `editor.ts`, and that file is reached only through `await import()`.
 */

import type { PageAnchor, PageProposalDto } from "@/types/api";

export type { PageAnchor, PageProposalDto } from "@/types/api";

export interface PageSelection {
  empty: boolean;
  anchor: PageAnchor;
  markdown: string;
  text: string;
  before: string;
  after: string;
  sectionHeading: string | null;
  nextHeading: string | null;
}

/** Texts and callbacks of the suggestion widgets (set by the page, so they follow the app language). */
export interface AiUi {
  label: string;
  accept: string;
  reject: string;
  tryAgain: string;
  notes: (p: PageProposalDto) => string[];
  onAction: (id: string, action: "accept" | "reject" | "retry") => void;
  /** Try again is offered (false for a proposal this tab cannot run again, e.g. one from before a reload). */
  canRetry: (id: string) => boolean;
}

export interface PagePart {
  anchor: PageAnchor;
  /** Markdown of the part (what PAGE_EDIT sends as `text`). */
  markdown: string;
  /** Plain text of the part. */
  text: string;
  before: string;
  after: string;
  sectionHeading: string | null;
  khmer: boolean;
}
export type PageParts =
  | { ok: true; parts: PagePart[]; inline: boolean; skipped: number }
  | { ok: false; reason: "empty" | "tooBig" | "onlyCodeOrTables"; cap?: number };

export interface PageEditorHandle {
  getMarkdown(): string;
  /** Replaces the document and clears undo history. */
  setMarkdown(markdown: string): void;
  setReadOnly(on: boolean): void;
  /** Document-changing transactions only. Returns the unsubscribe function. */
  onChange(fn: () => void): () => void;
  isComposing(): boolean;
  getSelection(): PageSelection;
  sections(): { index: number; title: string }[];
  /**
   * Stage 3: the text an action works on, cut into parts at block boundaries (`maxChars` per part; KM when the part has
   * Khmer letters). `"selection"`: a selection inside one block is one INLINE part (widened to whole words, and the
   * selection shows the widened range); a wider one is widened to whole top-level blocks. A number: that section of
   * `sections()`. Headings, code blocks, tables and dividers are skipped (kept as they are).
   */
  sectionParts(scope: "selection" | number, maxChars: { EN: number; KM: number }): PageParts;
  /** Stage 3: the index in `sections()` of the section that holds the caret (null in an empty page). */
  cursorSection(): number | null;
  job: { start(anchor: PageAnchor, label: string): boolean; draft(text: string): void; clear(): void };
  proposals: {
    show(p: PageProposalDto): "PLACED" | "STALE";
    accept(id: string): boolean;
    reject(id: string): void;
    focus(id: string): void;
    clear(): void;
    /** Ids of the placed proposals in document order. */
    order(): string[];
  };
  /** Stage 3: texts and callbacks of the suggestion widgets. */
  setAiUi(ui: AiUi): void;
  /** Stage 3: viewport box of the selection (for the Ask Lumen bubble and menu); null when unknown. */
  selectionBox(): { left: number; right: number; top: number; bottom: number; empty: boolean } | null;
  insertAtCursor(markdown: string): void;
  /**
   * Stage 2: where a section goes by outline order (before the heading of the first later READY item found in the
   * document, else the end), as an anchor for the preview and the Markdown ahead of that point (last `maxBefore` chars).
   */
  sectionSlot(laterTitles: string[], maxBefore: number): { anchor: PageAnchor; before: string };
  /** Stage 2: inserts a whole section at that point in one transaction and one undo step. */
  insertSection(markdown: string, laterTitles: string[]): boolean;
  wordCount(): number;
  print(title: string): void;
  focus(): void;
  destroy(): void;
  /** Stage 1: the toolbar's commands and state (an addition to the plan's handle). */
  tools: PageEditorTools;
}

export type PageBlockStyle = "paragraph" | "h2" | "h3" | "h4" | "other";
export type PageFormatCommand =
  | "bold" | "italic" | "strike" | "code"
  | "paragraph" | "h2" | "h3" | "h4"
  | "bulletList" | "orderedList" | "taskList" | "quote"
  | "codeBlock" | "table" | "divider"
  | "undo" | "redo";

export interface PageFormatState {
  block: PageBlockStyle;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  /** href of the link at the selection, or null. */
  link: string | null;
  bulletList: boolean;
  orderedList: boolean;
  taskList: boolean;
  quote: boolean;
  codeBlock: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

export interface PageEditorTools {
  format(cmd: PageFormatCommand): boolean;
  /** Sets (http, https or mailto only) or removes (null) the link on the selection; false when refused. */
  setLink(href: string | null): boolean;
  formatState(): PageFormatState;
  /** Selection or document changed. */
  onStateChange(fn: () => void): () => void;
  /** Caret at the first line of the body. */
  focusStart(): void;
  /** UTF-8 bytes of the plain text (an estimate of the page size, measured on demand). */
  textBytes(): number;
}

export interface PageEditorOptions {
  markdown: string;
  /** Accessible name of the editing area. */
  label: string;
  locale: "en" | "km";
  /** Shown in an empty page. */
  placeholder?: string;
  /** Paste guard: a paste that would pass this many bytes is refused; at 90 % a warning. */
  maxBytes?: number;
  onPasteLimit?: (kind: "refused" | "near") => void;
  /** Starts read-only. */
  readOnly?: boolean;
}

/** Characters of plain text kept on each side of an anchor. */
export const ANCHOR_CONTEXT = 64;
