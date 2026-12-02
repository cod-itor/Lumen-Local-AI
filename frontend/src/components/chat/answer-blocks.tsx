"use client";

import { Check, Copy, Table2, WrapText } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { csvCell } from "@/lib/evals-export";
import { cn } from "@/lib/utils";
import { useCopy } from "./assistant-answer";

/** Display names for the fence languages models use most; anything else is shown as written. */
const LANG_NAMES: Record<string, string> = {
  js: "JavaScript", javascript: "JavaScript", jsx: "JSX", ts: "TypeScript", typescript: "TypeScript", tsx: "TSX",
  py: "Python", python: "Python", java: "Java", kt: "Kotlin", kotlin: "Kotlin", c: "C", cpp: "C++", "c++": "C++",
  cs: "C#", csharp: "C#", go: "Go", rust: "Rust", rs: "Rust", rb: "Ruby", ruby: "Ruby", php: "PHP", swift: "Swift",
  sh: "Shell", bash: "Bash", zsh: "Zsh", shell: "Shell", ps1: "PowerShell", powershell: "PowerShell",
  sql: "SQL", html: "HTML", css: "CSS", scss: "SCSS", json: "JSON", yaml: "YAML", yml: "YAML", xml: "XML",
  md: "Markdown", markdown: "Markdown", text: "Text", txt: "Text", plaintext: "Text", dart: "Dart", r: "R",
};

export const langName = (lang: string | undefined) => (lang ? (LANG_NAMES[lang.toLowerCase()] ?? lang) : null);

const headBtn =
  "inline-flex h-[26px] items-center gap-1.5 rounded-[8px] px-2 text-[12px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-pressed:text-foreground motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring";

/**
 * A fenced code block in an answer: language name, Wrap toggle and Copy in a header that is there from the first
 * streamed line (so nothing jumps when the fence closes); a long block scrolls inside its own box.
 */
export function AnswerCode({ lang, code }: { lang?: string; code: string }) {
  const t = useMessages().app.chat.blocks;
  const [copied, copy] = useCopy();
  const [wrap, setWrap] = useState(false);
  const name = langName(lang) ?? t.code;
  return (
    <div className="w-full overflow-hidden rounded-[14px] border border-foreground/8 bg-foreground/7">
      <div className="flex items-center gap-1 border-b border-foreground/8 py-1 pr-1.5 pl-3">
        <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">{name}</span>
        <button type="button" aria-pressed={wrap} onClick={() => setWrap((w) => !w)} className={headBtn}>
          <WrapText aria-hidden className="size-3.5" />
          <span className="max-sm:sr-only">{t.wrap}</span>
        </button>
        <button type="button" onClick={() => copy(code)} className={headBtn}>
          {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
          <span aria-live="polite">{copied ? t.copied : t.copy}</span>
        </button>
      </div>
      <div
        role="region"
        tabIndex={0}
        aria-label={format(t.codeRegion, { lang: name })}
        className="max-h-[28rem] overflow-auto px-4 py-3 [scrollbar-width:thin] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <code
          className={cn(
            "block font-mono text-[13.5px] leading-[22px] text-foreground",
            wrap ? "break-words whitespace-pre-wrap" : "whitespace-pre",
          )}
        >
          {code}
        </code>
      </div>
    </div>
  );
}

/** The table's text as CSV; citation buttons inside cells are left out. Formula-like cells are defused by csvCell. */
export function tableCsv(table: HTMLTableElement): string {
  return [...table.rows]
    .map((row) =>
      [...row.cells]
        .map((cell) => {
          const copy = cell.cloneNode(true) as HTMLElement;
          copy.querySelectorAll("button").forEach((b) => b.remove());
          return csvCell((copy.textContent ?? "").replace(/\s+/g, " ").trim());
        })
        .join(","),
    )
    .join("\r\n");
}

/** A Markdown table in an answer: scrolls sideways inside its own box at narrow widths, with "Copy as CSV". */
export function AnswerTable({ children }: { children: ReactNode }) {
  const t = useMessages().app.chat.blocks;
  const ref = useRef<HTMLTableElement>(null);
  const [copied, copy] = useCopy();
  return (
    <div className="w-full overflow-hidden rounded-[14px] border border-border">
      <div className="flex items-center gap-1 border-b border-border py-1 pr-1.5 pl-3">
        <Table2 aria-hidden className="size-3.5 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">{t.table}</span>
        <button type="button" onClick={() => ref.current && copy(tableCsv(ref.current))} className={headBtn}>
          {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
          <span aria-live="polite">{copied ? t.copiedCsv : t.copyCsv}</span>
        </button>
      </div>
      <div
        role="region"
        tabIndex={0}
        aria-label={t.table}
        className="overflow-x-auto [scrollbar-width:thin] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <table ref={ref} className="w-full border-collapse text-[14px] leading-[22px] [&_tr:last-child>td]:border-b-0">
          {children}
        </table>
      </div>
    </div>
  );
}
