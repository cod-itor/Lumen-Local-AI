"use client";

import { memo, useEffect, useRef, type RefObject } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { tidyCitations } from "@/lib/citations";
import { AnswerCode, AnswerTable } from "./answer-blocks";

/**
 * Assistant Markdown (FRONTEND.md §6.1): GFM, no raw HTML, no images; links open in a new tab without referrer.
 * Styles match the prototype answer blocks.
 */
const components: Components = {
  p: ({ children }) => <p className="text-[15.5px] leading-[26px] text-foreground">{children}</p>,
  ul: ({ children }) => (
    <ul className="list-disc pl-[23px] text-[15.5px] leading-[26px] text-foreground marker:text-foreground">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="list-decimal pl-[23px] text-[15.5px] leading-[26px] text-foreground marker:text-muted-foreground">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="pl-[2px] [&>p]:inline">{children}</li>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  h1: ({ children }) => <h3 className="text-[19px] leading-[28px] font-semibold text-foreground">{children}</h3>,
  h2: ({ children }) => <h3 className="text-[17.5px] leading-[26px] font-semibold text-foreground">{children}</h3>,
  h3: ({ children }) => <h4 className="text-[16px] leading-[24px] font-semibold text-foreground">{children}</h4>,
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-border pl-3 text-muted-foreground">{children}</blockquote>
  ),
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="text-foreground underline decoration-foreground/35 underline-offset-2 hover:decoration-foreground">
      {children}
    </a>
  ),
  table: ({ children }) => <AnswerTable>{children}</AnswerTable>,
  // A minimum cell width: at a narrow width the table scrolls in its box instead of squeezing words letter by letter.
  th: ({ children }) => <th className="min-w-[7rem] border-b border-border px-3 py-1.5 text-left font-semibold">{children}</th>,
  td: ({ children }) => <td className="min-w-[7rem] border-b border-border/60 px-3 py-1.5 align-top">{children}</td>,
  hr: () => <hr className="border-border" />,
  img: () => null,
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const text = String(children ?? "");
    const lang = /language-([\w-]+)/.exec(className ?? "")?.[1];
    if (lang || text.includes("\n")) return <AnswerCode lang={lang} code={text.replace(/\n$/, "")} />;
    return <code className="rounded-[5px] bg-foreground/7 px-[5px] py-px font-mono text-[13.5px]">{children}</code>;
  },
};

/** A sentence the grounding verifier could not support (FRONTEND.md §6.2): matched by its leading text. */
export type Unsupported = {
  text: string;
  title: string;
  /** "marked": a sentence that cites the source the person is pointing at in the sources card (faint highlight). */
  kind?: "marked";
};

type MdNode = { type: string; value?: string; children?: MdNode[]; data?: Record<string, unknown> };
const CITE = /\[(\d+(?:\s*,\s*\d+)*)\]/g;

function citeNodes(value: string): MdNode[] {
  const out: MdNode[] = [];
  let last = 0;
  for (const m of value.matchAll(CITE)) {
    if (m.index > last) out.push({ type: "text", value: value.slice(last, m.index) });
    // One marker per number, so "[1, 3]" opens either passage.
    for (const n of m[1].replace(/\s+/g, "").split(",")) {
      out.push({
        type: "lumenCite",
        data: { hName: "span", hProperties: { className: "lumen-cite", "data-n": n } },
        children: [{ type: "text", value: n }],
      });
    }
    last = m.index + m[0].length;
  }
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

function splitText(value: string, targets: Unsupported[], cite: boolean): MdNode[] {
  for (const t of targets) {
    const i = t.text ? value.indexOf(t.text) : -1;
    if (i < 0) continue;
    const rest = targets.filter((x) => x !== t);
    return [
      ...(i > 0 ? splitText(value.slice(0, i), rest, cite) : []),
      {
        type: "lumenUnsupported",
        data: {
          hName: "span",
          hProperties: t.kind === "marked" ? { className: "lumen-marked" } : { className: "lumen-unsupported", title: t.title },
        },
        children: [{ type: "text", value: t.text }],
      },
      ...splitText(value.slice(i + t.text.length), rest, cite),
    ];
  }
  return cite ? citeNodes(value) : [{ type: "text", value }];
}

/** Splits off the last word of a node (text, inline code, or the last word inside bold/links/marks): [rest, tail]. */
function takeTail(node: MdNode): [MdNode | null, MdNode | null] {
  if (node.type === "text") {
    const m = /\S+$/.exec(node.value ?? "");
    if (!m) return [node, null];
    const before = (node.value ?? "").slice(0, m.index);
    return [before ? { type: "text", value: before } : null, { type: "text", value: m[0] }];
  }
  if (node.type === "inlineCode") return [null, node];
  if (node.type === "lumenCite" || !node.children?.length) return [node, null];
  const [rest, tail] = takeTail(node.children[node.children.length - 1]);
  if (!tail) return [node, null];
  const kept = [...node.children.slice(0, -1), ...(rest ? [rest] : [])];
  return [kept.length ? { ...node, children: kept } : null, { ...node, children: [tail] }];
}

/**
 * A marker never starts a line or sits alone on one: the word before it, the marker(s) and the punctuation right after
 * are one unbreakable inline box ("Google Play¹.").
 */
function glueCites(list: MdNode[]): MdNode[] {
  const out: MdNode[] = [];
  for (let i = 0; i < list.length; i++) {
    if (list[i].type !== "lumenCite") {
      out.push(list[i]);
      continue;
    }
    const group: MdNode[] = [];
    const prev = out.pop();
    if (prev) {
      const [rest, tail] = takeTail(prev);
      if (rest) out.push(rest);
      if (tail) group.push(tail);
    }
    while (i < list.length && list[i].type === "lumenCite") group.push(list[i++]);
    const after = list[i];
    const punct = after?.type === "text" ? /^[.,;:!?។)\]"'’”]+/.exec(after.value ?? "") : null;
    if (punct && after) {
      group.push({ type: "text", value: punct[0] });
      const left = (after.value ?? "").slice(punct[0].length);
      if (left) out.push(...[{ type: "lumenNowrap", data: { hName: "span", hProperties: { className: "lumen-nowrap" } }, children: group }, { type: "text", value: left }]);
      else out.push({ type: "lumenNowrap", data: { hName: "span", hProperties: { className: "lumen-nowrap" } }, children: group });
    } else {
      out.push({ type: "lumenNowrap", data: { hName: "span", hProperties: { className: "lumen-nowrap" } }, children: group });
      i--;
    }
  }
  return out;
}

/** remark plugin: `[n]` → citation markers glued to their word, unsupported sentences → dotted underline. Code is left alone. */
function remarkLumen(opts: { cite: boolean; unsupported: Unsupported[] }) {
  const walk = (node: MdNode) => {
    if (!node.children) return;
    const next: MdNode[] = [];
    for (const child of node.children) {
      if (child.type === "text" && child.value) next.push(...splitText(child.value, opts.unsupported, opts.cite));
      else {
        if (child.type !== "code" && child.type !== "inlineCode") walk(child);
        next.push(child);
      }
    }
    node.children = opts.cite && next.some((x) => x.type === "lumenCite") ? glueCites(next) : next;
  };
  return () => (tree: MdNode) => walk(tree);
}

const NONE: Unsupported[] = [];

function sameUnsupported(a: Unsupported[], b: Unsupported[]) {
  return a === b || (a.length === b.length && a.every((u, i) => u.text === b[i].text && u.title === b[i].title && u.kind === b[i].kind));
}

/**
 * Parsing Markdown is the costly part of a chat render, and the thread re-renders on every streamed token. The body is
 * memoized on its text, so earlier answers are not parsed again; the citation handler is read through a ref so a new
 * function from the parent never forces a re-parse (and is never stale).
 */
export function Markdown({
  text,
  onCite,
  citeLabels = NO_LABELS,
  unsupported = NONE,
}: {
  text: string;
  /** Turns `[n]` markers into buttons that open source n (placed by `tidyCitations`, glued to their word). */
  onCite?: (n: number) => void;
  /** Screen-reader name of marker n ("Source 1: notes.md, passage 2"). */
  citeLabels?: Record<number, string>;
  unsupported?: Unsupported[];
}) {
  const citeRef = useRef(onCite);
  useEffect(() => {
    citeRef.current = onCite;
  });
  const shown = onCite ? tidyCitations(text) : text;
  return <MarkdownBody text={shown} cite={!!onCite} citeRef={citeRef} labels={citeLabels} unsupported={unsupported} />;
}

const NO_LABELS: Record<number, string> = {};

function sameLabels(a: Record<number, string>, b: Record<number, string>) {
  if (a === b) return true;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[Number(k)] === b[Number(k)]);
}

const MarkdownBody = memo(
  MarkdownTree,
  (a, b) =>
    a.text === b.text && a.cite === b.cite && sameLabels(a.labels, b.labels) && sameUnsupported(a.unsupported, b.unsupported),
);

function MarkdownTree({
  text,
  cite,
  citeRef,
  labels,
  unsupported,
}: {
  text: string;
  cite: boolean;
  citeRef: RefObject<((n: number) => void) | undefined>;
  labels: Record<number, string>;
  unsupported: Unsupported[];
}) {
  const plugins = cite || unsupported.length ? [remarkGfm, remarkLumen({ cite, unsupported })] : [remarkGfm];
  const comps: Components = {
    ...components,
    span: ({ className, children, ...rest }) => {
      const props = rest as Record<string, unknown>;
      if (className === "lumen-cite" && cite) {
        const n = Number(props["data-n"]);
        return (
          <button
            type="button"
            onClick={() => citeRef.current?.(n)}
            aria-label={labels[n]}
            title={labels[n]}
            className="relative -top-[0.5em] ml-px inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-[5px] bg-foreground/[0.07] px-[3px] align-baseline text-[10.5px] leading-none font-semibold text-muted-foreground tabular-nums transition-colors hover:bg-brand-orange-soft hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-orange-strong"
          >
            {children}
          </button>
        );
      }
      if (className === "lumen-nowrap") return <span className="whitespace-nowrap">{children}</span>;
      if (className === "lumen-marked") {
        return <mark className="rounded-[4px] bg-brand-blue-soft text-inherit transition-colors">{children}</mark>;
      }
      if (className === "lumen-unsupported") {
        return (
          <span title={String(props.title ?? "")} className="underline decoration-brand-orange-strong decoration-dotted decoration-2 underline-offset-4">
            {children}
          </span>
        );
      }
      return <span className={className}>{children}</span>;
    },
  };
  return (
    <div className="flex w-full flex-col gap-[14px]">
      <ReactMarkdown remarkPlugins={plugins} skipHtml components={comps}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
