import {
  Editor,
  defaultValueCtx,
  editorViewCtx,
  editorViewOptionsCtx,
  parserCtx,
  remarkStringifyOptionsCtx,
  rootCtx,
  schemaCtx,
  serializerCtx,
} from "@milkdown/kit/core";
import { clipboard } from "@milkdown/kit/plugin/clipboard";
import { cursor } from "@milkdown/kit/plugin/cursor";
import { history } from "@milkdown/kit/plugin/history";
import { indent } from "@milkdown/kit/plugin/indent";
import { trailing } from "@milkdown/kit/plugin/trailing";
import {
  commonmark,
  imageAttr,
  imageSchema,
  insertImageCommand,
  linkAttr,
  remarkMarker,
  remarkPreserveEmptyLinePlugin,
  syncHeadingIdPlugin,
  updateImageCommand,
} from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import { lift, setBlockType, toggleMark, wrapIn } from "@milkdown/kit/prose/commands";
import { DOMSerializer, Fragment, Slice, type MarkType, type Node as PMNode, type NodeType, type Schema } from "@milkdown/kit/prose/model";
import { closeHistory, redo, redoDepth, undo, undoDepth } from "@milkdown/kit/prose/history";
import { liftListItem, wrapInList } from "@milkdown/kit/prose/schema-list";
import { EditorState, Plugin, PluginKey, TextSelection, type Transaction } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose, $remark } from "@milkdown/kit/utils";
import { anchorOf, createAiPlugin, offsetAt, posAt, textIndex } from "./ai-plugin";
import "./editor.css";
import type {
  PageAnchor,
  PageEditorHandle,
  PageEditorOptions,
  PageEditorTools,
  PageFormatCommand,
  PageFormatState,
  PagePart,
  PageParts,
  PageSelection,
} from "./types";

/**
 * The page editor (plan §3.10). The ONLY file that imports @milkdown/kit, and it is reached only through
 * `await import("@/lib/pages/editor")`, so the library never lands in a chunk another route loads.
 *
 * Schema: CommonMark + GFM (tables, strikethrough, task lists; GFM footnotes stay because remark-gfm produces them).
 * No image node: `![alt](url)` becomes the link `[alt](url)`. Raw HTML is kept as literal text. No math.
 * Serialiser fixed: `-` bullets, `*` emphasis, `**` strong, backtick fences, `---` rules, ATX headings, incrementing
 * list numbers, LF, one trailing newline.
 */

const SAFE_HREF = /^(https?:|mailto:)/i;
export const isSafeHref = (href: string | null | undefined) => !!href && SAFE_HREF.test(href.trim());
const KHMER = /[ក-៿᧠-᧿]/;

// ---- Markdown (remark) clean-up ------------------------------------------------------------------------------------

type MdNode = { type: string; url?: string; alt?: string | null; title?: string | null; value?: string; children?: MdNode[] };

/** Images become links (http/https) or their alt text; links with any other scheme keep only their text. */
function cleanTree(node: MdNode) {
  if (!node.children) return;
  const out: MdNode[] = [];
  for (const child of node.children) {
    if (child.type === "image") {
      const alt = child.alt ?? "";
      if (isSafeHref(child.url) && !/^mailto:/i.test(child.url ?? "")) {
        out.push({ type: "link", url: child.url, title: child.title ?? null, children: [{ type: "text", value: alt || child.url || "" }] });
      } else if (alt) out.push({ type: "text", value: alt });
      continue;
    }
    if (child.type === "link" && !isSafeHref(child.url)) {
      cleanTree(child);
      out.push(...(child.children ?? []));
      continue;
    }
    cleanTree(child);
    out.push(child);
  }
  node.children = out;
}

const remarkLumenClean = $remark("remarkLumenClean", () => () => (tree: unknown) => {
  cleanTree(tree as MdNode);
});

// ---- pasted HTML clean-up ------------------------------------------------------------------------------------------

const DROP_TAGS = "script,style,iframe,frame,frameset,object,embed,link,meta,base,noscript,template,svg,math,form,input,button,select,textarea,video,audio,source,canvas";

/** Runs on an inert document (DOMParser never runs scripts or loads images). */
export function cleanPastedHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll(DROP_TAGS).forEach((el) => el.remove());
  doc.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") ?? "";
    if (/^https?:/i.test(src.trim())) {
      const a = doc.createElement("a");
      a.setAttribute("href", src.trim());
      a.textContent = img.getAttribute("alt") || src.trim();
      img.replaceWith(a);
    } else img.remove();
  });
  doc.querySelectorAll("a").forEach((a) => {
    if (!isSafeHref(a.getAttribute("href"))) a.replaceWith(...Array.from(a.childNodes));
  });
  doc.querySelectorAll("*").forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || name === "style" || name === "srcdoc" || name === "formaction") el.removeAttribute(attr.name);
    }
  });
  return doc.body.innerHTML;
}

// ---- small plugins -------------------------------------------------------------------------------------------------

/** Safety net for every path (paste, drop, commands): a link mark with an unsafe href never stays in the document. */
function linkGuard() {
  return new Plugin({
    key: new PluginKey("lumen-link-guard"),
    appendTransaction(trs, _old, state) {
      if (!trs.some((t) => t.docChanged)) return null;
      const link = state.schema.marks.link;
      if (!link) return null;
      // Every step's range in the final document. A mark step (AddMarkStep) has an empty step map, so ranges come from
      // the steps' own from/to, not only from the mappings (a raw "add link" transaction was missed that way).
      let ranges: [number, number][] = [];
      for (const t of trs) {
        ranges = ranges.map(([a, b]) => [t.mapping.map(a, -1), t.mapping.map(b, 1)]);
        t.steps.forEach((step, i) => {
          const s = step as unknown as { from?: number; to?: number };
          if (typeof s.from !== "number" || typeof s.to !== "number") return;
          const own = step.getMap();
          const rest = t.mapping.slice(i + 1);
          ranges.push([rest.map(own.map(s.from, -1), -1), rest.map(own.map(s.to, 1), 1)]);
        });
      }
      const size = state.doc.content.size;
      let tr: Transaction | null = null;
      for (const [from, to] of ranges) {
        const a = Math.max(0, Math.min(from, size));
        const b = Math.max(a, Math.min(to, size));
        state.doc.nodesBetween(a, b, (node, pos) => {
          if (!node.isText) return true;
          for (const mark of node.marks) {
            if (mark.type === link && !isSafeHref(mark.attrs.href as string)) {
              tr = (tr ?? state.tr).removeMark(pos, pos + node.nodeSize, mark);
            }
          }
          return false;
        });
      }
      return tr;
    },
  });
}

/** Khmer blocks get a taller line height (decoration only; recomputed for the changed top-level blocks). */
function khmerBlocks() {
  const key = new PluginKey<DecorationSet>("lumen-khmer");
  const decorate = (doc: PMNode, from = 0, to = doc.content.size) => {
    const decos: Decoration[] = [];
    doc.nodesBetween(from, to, (node, pos) => {
      if (node.isTextblock) {
        if (KHMER.test(node.textContent)) decos.push(Decoration.node(pos, pos + node.nodeSize, { class: "lumen-km", lang: "km" }));
        return false;
      }
      return true;
    });
    return decos;
  };
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: (_c, state) => DecorationSet.create(state.doc, decorate(state.doc)),
      apply(tr, set) {
        if (!tr.docChanged) return set;
        let next = set.map(tr.mapping, tr.doc);
        const ranges: [number, number][] = [];
        tr.mapping.maps.forEach((map, i) => {
          const after = tr.mapping.slice(i + 1);
          map.forEach((_s, _e, from, to) => ranges.push([after.map(from, -1), after.map(to, 1)]));
        });
        for (const [a, b] of ranges) {
          const from = Math.max(0, a);
          const to = Math.min(tr.doc.content.size, b);
          // Widen to whole top-level blocks.
          const $a = tr.doc.resolve(from);
          const $b = tr.doc.resolve(to);
          const start = $a.depth > 0 ? $a.before(1) : from;
          const end = $b.depth > 0 ? $b.after(1) : to;
          next = next.remove(next.find(start, end));
          next = next.add(tr.doc, decorate(tr.doc, start, end));
        }
        return next;
      },
    },
    props: { decorations: (state) => key.getState(state) },
  });
}

type Listeners = Set<() => void>;

const utf8 = new TextEncoder();
const bytesOf = (s: string) => utf8.encode(s).length;
const plainOf = (doc: PMNode) => doc.textBetween(0, doc.content.size, "\n", " ");

/** The empty page shows a hint (a decoration, so it never enters the document). */
function placeholder(text: string | undefined) {
  return new Plugin({
    key: new PluginKey("lumen-placeholder"),
    props: {
      decorations(state) {
        const { doc } = state;
        const first = doc.firstChild;
        if (!text || doc.childCount !== 1 || !first || first.type.name !== "paragraph" || first.content.size > 0) return null;
        return DecorationSet.create(doc, [Decoration.node(0, first.nodeSize, { class: "lumen-empty", "data-placeholder": text })]);
      },
    },
  });
}

/** Change notices, link clicks (Ctrl/Cmd only), checklist boxes, the paste size guard and dropped files (never navigate). */
function behaviour(listeners: Listeners, stateListeners: Listeners, quiet: { on: boolean }, opts: PageEditorOptions) {
  return new Plugin({
    key: new PluginKey("lumen-behaviour"),
    view: () => ({
      update(view, prev) {
        const docChanged = !prev.doc.eq(view.state.doc);
        if (!quiet.on && docChanged) listeners.forEach((fn) => fn());
        if (docChanged || !prev.selection.eq(view.state.selection) || prev.storedMarks !== view.state.storedMarks) {
          stateListeners.forEach((fn) => fn());
        }
      },
    }),
    props: {
      handleDrop(_view, event) {
        // Files never navigate away and never enter the page.
        if (event.dataTransfer?.files?.length) {
          event.preventDefault();
          return true;
        }
        return false;
      },
      handleDOMEvents: {
        // The paste is measured here, before Milkdown's clipboard plugin (which handles pastes in its own
        // handlePaste) or anything else parses or inserts it: page text minus the replaced selection plus the paste.
        paste(view, event) {
          const max = opts.maxBytes;
          const data = event.clipboardData;
          if (!max || !data || !view.editable) return false;
          let pasted = data.getData("text/plain");
          if (!pasted) {
            const html = data.getData("text/html");
            pasted = html ? (new DOMParser().parseFromString(html, "text/html").body.textContent ?? "") : "";
          }
          const { from, to } = view.state.selection;
          const now = bytesOf(plainOf(view.state.doc)) - bytesOf(view.state.doc.textBetween(from, to, "\n", " "));
          const total = now + bytesOf(pasted);
          if (total > max) {
            event.preventDefault();
            opts.onPasteLimit?.("refused");
            return true;
          }
          if (total > max * 0.9) opts.onPasteLimit?.("near");
          return false;
        },
        mousedown(view, event) {
          // The checklist box is the item's ::before, left of its text: a press there ticks or unticks the item.
          const li = event.target as HTMLElement | null;
          if (!view.editable || !li || li.tagName !== "LI" || li.dataset.itemType !== "task") return false;
          if (event.clientX >= li.getBoundingClientRect().left) return false;
          const pos = view.posAtDOM(li, 0) - 1;
          const node = pos >= 0 ? view.state.doc.nodeAt(pos) : null;
          if (!node || node.type.name !== "list_item") return false;
          event.preventDefault();
          view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: !node.attrs.checked }));
          return true;
        },
        click(_view, event) {
          const a = (event.target as HTMLElement | null)?.closest?.("a");
          if (!a) return false;
          event.preventDefault();
          const href = a.getAttribute("href");
          if ((event.ctrlKey || event.metaKey) && isSafeHref(href)) window.open(href!, "_blank", "noopener,noreferrer");
          return true;
        },
        dragover(_view, event) {
          if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
          return false;
        },
      },
    },
  });
}

// ---- toolbar commands ----------------------------------------------------------------------------------------------

function markActive(state: EditorState, type: MarkType | undefined): boolean {
  if (!type) return false;
  const { from, to, empty, $from } = state.selection;
  if (empty) return !!type.isInSet(state.storedMarks ?? $from.marks());
  return state.doc.rangeHasMark(from, to, type);
}

/** The nearest list around the selection: its type and whether its items are checklist items. */
function listAround(state: EditorState): { type: string; task: boolean } | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type.name === "bullet_list" || node.type.name === "ordered_list") {
      const item = node.firstChild;
      return { type: node.type.name, task: item?.attrs.checked != null };
    }
  }
  return null;
}

function inside(state: EditorState, name: string): boolean {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === name) return true;
  return false;
}

/** Sets `checked` on every item of the list around the selection (null: plain bullets, false: checklist). */
function setChecked(view: EditorView, checked: boolean | null) {
  const { state } = view;
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type.name !== "bullet_list" && node.type.name !== "ordered_list") continue;
    const start = $from.before(d);
    const tr = state.tr;
    node.forEach((item, offset) => {
      if (item.type.name === "list_item") tr.setNodeMarkup(start + 1 + offset, undefined, { ...item.attrs, checked: checked === null ? null : (item.attrs.checked ?? checked) });
    });
    view.dispatch(tr);
    return;
  }
}

function makeTools(view: EditorView, schema: Schema, editable: () => boolean, stateListeners: Listeners): PageEditorTools {
  const n = schema.nodes;
  const mk = schema.marks;
  const run = (cmd: (s: EditorState, d?: (tr: Transaction) => void) => boolean) => {
    if (!editable()) return false;
    const ok = cmd(view.state, view.dispatch);
    view.focus();
    return ok;
  };
  const block = (type: NodeType | undefined, attrs?: Record<string, unknown>) => (type ? run(setBlockType(type, attrs)) : false);

  const list = (name: "bullet_list" | "ordered_list", task: boolean) => {
    if (!editable()) return false;
    const around = listAround(view.state);
    if (around && around.type === name && around.task === task) {
      // Same list again: back to paragraphs.
      return run(liftListItem(n.list_item));
    }
    if (around && around.type === name) {
      setChecked(view, task ? false : null);
      view.focus();
      return true;
    }
    if (around) run(liftListItem(n.list_item));
    const ok = run(wrapInList(n[name]));
    if (ok && task) setChecked(view, false);
    return ok;
  };

  const table = () => {
    if (!editable() || !n.table) return false;
    const cell = (type: NodeType) => type.createAndFill()!;
    const row = (type: NodeType, cellType: NodeType) => type.create(null, Fragment.from([cell(cellType), cell(cellType), cell(cellType)]));
    const t = n.table.create(null, [row(n.table_header_row, n.table_header), row(n.table_row, n.table_cell), row(n.table_row, n.table_cell)]);
    const { $from } = view.state.selection;
    const at = $from.depth > 0 ? $from.after(1) : view.state.selection.from;
    const tr = view.state.tr.insert(at, t);
    tr.setSelection(TextSelection.near(tr.doc.resolve(at + 3)));
    view.dispatch(tr.scrollIntoView());
    view.focus();
    return true;
  };

  const divider = () => {
    if (!editable() || !n.hr) return false;
    const { $from } = view.state.selection;
    const at = $from.depth > 0 ? $from.after(1) : view.state.selection.from;
    const tr = view.state.tr.insert(at, [n.hr.create(), n.paragraph.create()]);
    tr.setSelection(TextSelection.near(tr.doc.resolve(at + 2)));
    view.dispatch(tr.scrollIntoView());
    view.focus();
    return true;
  };

  const commands: Record<PageFormatCommand, () => boolean> = {
    bold: () => run(toggleMark(mk.strong)),
    italic: () => run(toggleMark(mk.emphasis)),
    strike: () => (mk.strike_through ? run(toggleMark(mk.strike_through)) : false),
    code: () => run(toggleMark(mk.inlineCode)),
    paragraph: () => block(n.paragraph),
    h2: () => block(n.heading, { level: 2 }),
    h3: () => block(n.heading, { level: 3 }),
    h4: () => block(n.heading, { level: 4 }),
    bulletList: () => list("bullet_list", false),
    orderedList: () => list("ordered_list", false),
    taskList: () => list("bullet_list", true),
    quote: () => (inside(view.state, "blockquote") ? run(lift) : run(wrapIn(n.blockquote))),
    codeBlock: () => (view.state.selection.$from.parent.type === n.code_block ? block(n.paragraph) : block(n.code_block)),
    table,
    divider,
    undo: () => run(undo),
    redo: () => run(redo),
  };

  return {
    format: (cmd) => commands[cmd](),
    setLink(href) {
      if (!editable()) return false;
      const link = mk.link;
      const { state } = view;
      let { from, to } = state.selection;
      if (from === to) {
        // A caret inside a link: the whole link.
        const $pos = state.doc.resolve(from);
        const node = $pos.parent.childAfter($pos.parentOffset).node ?? $pos.nodeBefore;
        const mark = node && link.isInSet(node.marks);
        if (mark) {
          let a = from;
          let b = from;
          while (a > $pos.start() && state.doc.rangeHasMark(a - 1, a, link)) a--;
          while (b < $pos.end() && state.doc.rangeHasMark(b, b + 1, link)) b++;
          from = a;
          to = b;
        }
      }
      if (href === null) {
        view.dispatch(state.tr.removeMark(from, to, link));
        view.focus();
        return true;
      }
      const clean = href.trim();
      if (!isSafeHref(clean)) return false;
      const tr = state.tr;
      if (from === to) {
        tr.insert(from, schema.text(clean, [link.create({ href: clean })]));
      } else {
        tr.removeMark(from, to, link).addMark(from, to, link.create({ href: clean }));
      }
      view.dispatch(tr);
      view.focus();
      return true;
    },
    formatState(): PageFormatState {
      const { state } = view;
      const parent = state.selection.$from.parent;
      const level = parent.type.name === "heading" ? Number(parent.attrs.level) : 0;
      const around = listAround(state);
      let link: string | null = null;
      const marks = state.selection.empty ? (state.storedMarks ?? state.selection.$from.marks()) : [];
      const lm = marks.find((x) => x.type === mk.link);
      if (lm) link = String(lm.attrs.href);
      else if (!state.selection.empty) {
        state.doc.nodesBetween(state.selection.from, state.selection.to, (node) => {
          const m = link === null ? mk.link.isInSet(node.marks) : null;
          if (m) link = String(m.attrs.href);
        });
      }
      return {
        block:
          parent.type.name === "paragraph" ? "paragraph" : level === 2 ? "h2" : level === 3 ? "h3" : level === 4 ? "h4" : "other",
        bold: markActive(state, mk.strong),
        italic: markActive(state, mk.emphasis),
        strike: markActive(state, mk.strike_through),
        code: markActive(state, mk.inlineCode),
        link,
        bulletList: around?.type === "bullet_list" && !around.task,
        orderedList: around?.type === "ordered_list",
        taskList: !!around?.task,
        quote: inside(state, "blockquote"),
        codeBlock: parent.type === n.code_block,
        canUndo: undoDepth(state) > 0,
        canRedo: redoDepth(state) > 0,
      };
    },
    onStateChange(fn) {
      stateListeners.add(fn);
      return () => stateListeners.delete(fn);
    },
    focusStart() {
      const sel = TextSelection.atStart(view.state.doc);
      view.dispatch(view.state.tr.setSelection(sel).scrollIntoView());
      view.focus();
    },
    textBytes: () => bytesOf(plainOf(view.state.doc)),
  };
}

// ---- check-page hooks (used by /dev/pages-check only) ---------------------------------------------------------------

export interface PageEditorDebug {
  dom: HTMLElement;
  plainText(): string;
  /** Inserts text at a plain-text offset as a normal transaction; false when it was refused. */
  insertTextAt(offset: number, text: string): boolean;
  select(fromOffset: number, toOffset: number): void;
  undo(): boolean;
  /** Removes the plain text between two offsets (a normal edit). */
  deleteRange(fromOffset: number, toOffset: number): void;
  /** Milliseconds to turn Markdown into a document, without drawing it. */
  timeParse(markdown: string): number;
  /** Adds a link mark with any href over plain-text offsets as one raw transaction (the link guard must undo it). */
  addLinkMark(fromOffset: number, toOffset: number, href: string): void;
}
const debugs = new WeakMap<PageEditorHandle, PageEditorDebug>();
export const debugEditor = (h: PageEditorHandle): PageEditorDebug | null => debugs.get(h) ?? null;

// ---- the editor ----------------------------------------------------------------------------------------------------

const DROP = new Set<unknown>(
  // Heading ids are not used and syncing them made an extra transaction on every edit of a long page.
  [imageAttr, imageSchema, insertImageCommand, updateImageCommand, remarkMarker, remarkPreserveEmptyLinePlugin, syncHeadingIdPlugin].flat(),
);

/**
 * Citation markers are plain text, but the serialiser escapes their bracket (`\[1]`). Outside code, `\[n]` and
 * `\[n, m]` are written back as `[n]` when nothing follows that could make them a link or a definition.
 */
const CITE = /(?<!\\)\\\[(\d{1,3}(?:,\s?\d{1,3})*)\](?![(\[:])/g;

function unescapeCitations(md: string): string {
  if (!md.includes("\\[")) return md;
  let fence: string | null = null;
  return md
    .split("\n")
    .map((line) => {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (fence) {
        if (open && open[1][0] === fence[0] && open[1].length >= fence.length && line.trim() === open[1]) fence = null;
        return line;
      }
      if (open) {
        fence = open[1];
        return line;
      }
      if (/^( {4}|\t)/.test(line)) return line;
      // Leave inline code spans alone: only the parts between them change.
      return line
        .split(/(`+[^`]*`+)/)
        .map((part, i) => (i % 2 === 1 ? part : part.replace(CITE, "[$1]")))
        .join("");
    })
    .join("\n");
}

/** Fixed Markdown form: citation markers unescaped, LF line ends and exactly one trailing newline. */
const tidy = (md: string) => unescapeCitations(md.replace(/\r\n?/g, "\n")).replace(/\s+$/, "") + "\n";

function wordsOf(text: string, locale: string): number {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const seg = new Intl.Segmenter(locale === "km" ? "km" : "en", { granularity: "word" });
    let n = 0;
    for (const s of seg.segment(text)) if (s.isWordLike) n++;
    return n;
  }
  return text.split(/\s+/).filter(Boolean).length;
}

/**
 * Where a section goes by outline order (API_CONTRACT §6.13, rule R5): before the first top-level `## ` heading whose
 * text is one of the later outline titles, else null (= the end).
 */
function slotPos(doc: PMNode, laterTitles: string[]): number | null {
  if (!laterTitles.length) return null;
  const wanted = new Set(laterTitles.map((t) => t.trim().toLowerCase()));
  let found: number | null = null;
  doc.forEach((node, offset) => {
    if (found !== null) return;
    if (node.type.name === "heading" && node.attrs.level === 2 && wanted.has(node.textContent.trim().toLowerCase())) found = offset;
  });
  return found;
}

// ---- stage 3: the parts of an action ------------------------------------------------------------------------------

type Sec = { title: string; headingFrom: number; from: number; to: number };

/** Sections as `sections()` lists them: text before the first `## ` (only when there is some), then one per `## `. */
function sectionRanges(doc: PMNode, isH2: (n: PMNode) => boolean): Sec[] {
  const out: Sec[] = [];
  let pre: Sec | null = { title: "", headingFrom: 0, from: 0, to: doc.content.size };
  let preText = false;
  doc.forEach((node, offset) => {
    if (isH2(node)) {
      if (pre) {
        pre.to = offset;
        pre = null;
      }
      const last = out[out.length - 1];
      if (last) last.to = offset;
      out.push({ title: node.textContent, headingFrom: offset, from: offset + node.nodeSize, to: doc.content.size });
    } else if (pre && node.content.size > 0) preText = true;
  });
  const first: Sec = { title: "", headingFrom: 0, from: 0, to: out[0]?.headingFrom ?? doc.content.size };
  return preText ? [first, ...out] : out;
}

/** Start of the first and end of the last text inside a block (where a plain-text anchor begins and ends). */
function textBounds(doc: PMNode, from: number, to: number): { start: number; end: number } {
  let start = -1;
  let end = from;
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isTextblock) {
      if (start < 0) start = pos + 1;
      end = pos + 1 + node.content.size;
      return false;
    }
    if (node.isLeaf && node.isBlock) {
      if (start < 0) start = pos;
      end = pos + 1;
    }
    return true;
  });
  return { start: start < 0 ? from : start, end };
}

/** Widens [from, to) inside one textblock to whole words (Intl.Segmenter, so Khmer words without spaces work too). */
function widenToWords(doc: PMNode, from: number, to: number, locale: string): { from: number; to: number } {
  const $f = doc.resolve(from);
  const parent = $f.parent;
  const start = $f.start();
  const text = parent.textBetween(0, parent.content.size, undefined, "￼");
  let a = from - start;
  let b = to - start;
  if (typeof Intl === "undefined" || !("Segmenter" in Intl)) return { from, to };
  const seg = new Intl.Segmenter(KHMER.test(text) ? "km" : locale, { granularity: "word" });
  for (const s of seg.segment(text)) {
    const e = s.index + s.segment.length;
    if (!s.isWordLike) continue;
    if (s.index < a && e > a) a = s.index;
    if (s.index < b && e > b) b = e;
  }
  return { from: start + a, to: start + b };
}

const SKIP_BLOCKS = new Set(["heading", "code_block", "table", "hr"]);

function partsOf(
  view: EditorView,
  scope: "selection" | number,
  maxChars: { EN: number; KM: number },
  serialize: (doc: PMNode) => string,
  schema: Schema,
  isH2: (n: PMNode) => boolean,
  locale: string,
): PageParts {
  const { doc, selection } = view.state;
  const index = textIndex(doc);
  const headingBefore = (pos: number) => {
    let h: string | null = null;
    doc.forEach((node, offset) => {
      if (isH2(node) && offset < pos) h = node.textContent;
    });
    return h;
  };
  const context = (a: number, b: number) => ({
    before: index.text.slice(Math.max(0, a - 400), a),
    after: index.text.slice(b, b + 300),
  });
  const capOf = (text: string) => (KHMER.test(text) ? maxChars.KM : maxChars.EN);

  let from: number;
  let to: number;
  if (scope === "selection") {
    if (selection.empty) return { ok: false, reason: "empty" };
    const $f = doc.resolve(selection.from);
    const $t = doc.resolve(selection.to);
    const whole = $f.parentOffset === 0 && $t.parentOffset === $t.parent.content.size;
    if ($f.sameParent($t) && $f.parent.isTextblock && !whole) {
      // One INLINE part: whole words, shown as the new selection.
      const w = widenToWords(doc, selection.from, selection.to, locale);
      if (w.from !== selection.from || w.to !== selection.to) {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, w.from, w.to)));
      }
      const a = offsetAt(index, w.from);
      const b = offsetAt(index, w.to);
      const text = index.text.slice(a, b);
      if (!text.trim()) return { ok: false, reason: "empty" };
      if (text.length > capOf(text)) return { ok: false, reason: "tooBig", cap: capOf(text) };
      const slice = doc.slice(w.from, w.to);
      const sub = schema.topNodeType.createAndFill(undefined, schema.nodes.paragraph.create(null, slice.content.firstChild?.isTextblock ? slice.content.firstChild.content : slice.content));
      const markdown = sub ? serialize(sub).replace(/\n$/, "") : text;
      const anchor = anchorOf(doc, w.from, w.to, index);
      return {
        ok: true,
        inline: true,
        skipped: 0,
        parts: [{ anchor: anchor.kind === "RANGE" ? { ...anchor, inline: true } : anchor, markdown, text, ...context(a, b), sectionHeading: headingBefore(w.from), khmer: KHMER.test(text) }],
      };
    }
    from = selection.from;
    to = selection.to;
  } else {
    const sec = sectionRanges(doc, isH2)[scope];
    if (!sec || sec.to <= sec.from) return { ok: false, reason: "empty" };
    from = sec.from;
    to = sec.to;
  }

  // Whole top-level blocks, grouped up to the cap; skipped blocks end a group and stay as they are.
  type Block = { node: PMNode; pos: number; md: string; text: string };
  const groups: Block[][] = [];
  let group: Block[] = [];
  let skipped = 0;
  let any = false;
  const close = () => {
    while (group.length && group[group.length - 1].node.content.size === 0) group.pop();
    if (group.length) groups.push(group);
    group = [];
  };
  let tooBig = 0;
  doc.forEach((node, pos) => {
    const end = pos + node.nodeSize;
    if (tooBig || end <= from || pos >= to) return;
    if (SKIP_BLOCKS.has(node.type.name)) {
      if (node.type.name !== "heading") any = true;
      skipped++;
      close();
      return;
    }
    if (node.content.size === 0) {
      if (group.length) group.push({ node, pos, md: "", text: "" });
      return;
    }
    any = true;
    const md = serialize(schema.topNodeType.create(null, node)).replace(/\n$/, "");
    const text = node.textBetween(0, node.content.size, "\n", "￼");
    const cap = capOf(text);
    if (md.length > cap) {
      tooBig = cap;
      return;
    }
    const size = group.reduce((n, b) => n + b.md.length + 2, 0);
    const groupText = group.map((b) => b.text).join("\n") + text;
    if (group.length && size + md.length > capOf(groupText)) close();
    group.push({ node, pos, md, text });
  });
  if (tooBig) return { ok: false, reason: "tooBig", cap: tooBig };
  close();
  if (!groups.length) return { ok: false, reason: any ? "onlyCodeOrTables" : "empty" };

  const parts: PagePart[] = groups.map((g) => {
    const first = g[0];
    const last = g[g.length - 1];
    const { start } = textBounds(doc, first.pos, first.pos + first.node.nodeSize);
    const { end } = textBounds(doc, last.pos, last.pos + last.node.nodeSize);
    const anchor = anchorOf(doc, start, end, index);
    const a = offsetAt(index, start);
    const b = offsetAt(index, end);
    const text = index.text.slice(a, b);
    return {
      anchor: anchor.kind === "RANGE" ? { ...anchor, inline: false } : anchor,
      markdown: g.map((x) => x.md).filter(Boolean).join("\n\n"),
      text,
      ...context(a, b),
      sectionHeading: headingBefore(first.pos),
      khmer: KHMER.test(text),
    };
  });
  return { ok: true, inline: false, skipped, parts };
}

export async function createPageEditor(root: HTMLElement, opts: PageEditorOptions): Promise<PageEditorHandle> {
  const listeners: Listeners = new Set();
  const stateListeners: Listeners = new Set();
  const quiet = { on: false };
  let readOnly = opts.readOnly ?? false;
  // Filled once the editor exists; the AI plugin parses accepted Markdown with the same sanitising parser.
  let parseMd: (md: string) => PMNode | null = () => null;
  let renderFragment: (content: Fragment) => HTMLElement | DocumentFragment | null = () => null;
  const ai = createAiPlugin(
    (md) => parseMd(md),
    (content) => renderFragment(content),
  );

  const editor = Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root);
      ctx.set(defaultValueCtx, opts.markdown);
      ctx.update(remarkStringifyOptionsCtx, (prev) => ({
        ...prev,
        // Milkdown replaces the strong and emphasis writers with ones that never encode the letter next to a mark, so
        // `**ចប់។**ក` (bold ending in the Khmer full stop before a letter) did not re-parse. The library's own writers
        // encode that letter (`**ចប់។**&#x1780;`), which re-parses to the same text and bold. Milkdown's text writer stays.
        handlers: { text: prev.handlers?.text },
        bullet: "-" as const,
        bulletOther: "*" as const,
        emphasis: "*" as const,
        strong: "*" as const,
        fence: "`" as const,
        fences: true,
        rule: "-" as const,
        ruleRepetition: 3,
        ruleSpaces: false,
        setext: false,
        closeAtx: false,
        incrementListMarker: true,
        listItemIndent: "one" as const,
      }));
      ctx.set(linkAttr.key, () => ({ target: "_blank", rel: "noopener noreferrer nofollow" }));
      ctx.update(editorViewOptionsCtx, (prev) => ({
        ...prev,
        editable: () => !readOnly,
        attributes: {
          class: "lumen-page-doc",
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": opts.label,
          lang: opts.locale,
          spellcheck: "true",
        },
        transformPastedHTML: (html: string, v: EditorView) => cleanPastedHtml(prev.transformPastedHTML ? prev.transformPastedHTML(html, v) : html),
      }));
    })
    .use(commonmark.filter((p) => !DROP.has(p)))
    .use(gfm)
    .use(history)
    .use(clipboard)
    .use(indent)
    .use(trailing)
    .use(cursor)
    .use(remarkLumenClean)
    .use($prose(() => linkGuard()))
    .use($prose(() => khmerBlocks()))
    .use($prose(() => placeholder(opts.placeholder)))
    .use($prose(() => behaviour(listeners, stateListeners, quiet, opts)))
    .use($prose(() => ai.plugin));

  await editor.create();

  // Files dropped anywhere on the editor never navigate away (also where ProseMirror finds no text position).
  const stopFiles = (e: DragEvent) => {
    if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
  };
  root.addEventListener("dragover", stopFiles);
  root.addEventListener("drop", stopFiles);

  const ctxGet = <T>(fn: (ctx: Parameters<Parameters<typeof editor.action>[0]>[0]) => T): T => editor.action(fn);
  const view = ctxGet((ctx) => ctx.get(editorViewCtx));
  const schema: Schema = ctxGet((ctx) => ctx.get(schemaCtx));
  const parser = ctxGet((ctx) => ctx.get(parserCtx));
  const serializer = ctxGet((ctx) => ctx.get(serializerCtx));
  parseMd = (md) => {
    try {
      const doc = parser(md);
      return typeof doc === "string" ? null : (doc as PMNode);
    } catch {
      return null;
    }
  };
  const serialize = (doc: PMNode) => tidy(serializer(doc));
  const domSerializer = DOMSerializer.fromSchema(schema);
  renderFragment = (content) => {
    try {
      return domSerializer.serializeFragment(content);
    } catch {
      return null;
    }
  };
  ai.attach(view);

  const topLevelHeading = (node: PMNode) => node.type.name === "heading" && node.attrs.level === 2;

  const handle: PageEditorHandle = {
    getMarkdown: () => serialize(view.state.doc),
    setMarkdown(markdown) {
      const doc = parseMd(markdown);
      if (!doc) throw new Error("This Markdown could not be read.");
      quiet.on = true;
      try {
        // A new state with the same plugins: the undo history starts empty.
        view.updateState(EditorState.create({ schema, doc, plugins: view.state.plugins }));
      } finally {
        quiet.on = false;
      }
    },
    setReadOnly(on) {
      readOnly = on;
      view.setProps({ editable: () => !readOnly });
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    isComposing: () => view.composing,
    getSelection(): PageSelection {
      const { doc, selection } = view.state;
      const index = textIndex(doc);
      const anchor: PageAnchor = anchorOf(doc, selection.from, selection.to, index);
      const a = offsetAt(index, selection.from);
      const b = offsetAt(index, selection.to);
      let markdown = "";
      if (!selection.empty) {
        const slice = selection.content();
        const sub = schema.topNodeType.createAndFill(undefined, slice.content);
        markdown = sub ? serialize(sub).replace(/\n$/, "") : "";
      }
      let sectionHeading: string | null = null;
      let nextHeading: string | null = null;
      doc.forEach((node, offset) => {
        if (!topLevelHeading(node)) return;
        if (offset < selection.from) sectionHeading = node.textContent;
        else if (nextHeading === null) nextHeading = node.textContent;
      });
      return {
        empty: selection.empty,
        anchor,
        markdown,
        text: index.text.slice(a, b),
        before: index.text.slice(Math.max(0, a - 1200), a),
        after: index.text.slice(b, b + 600),
        sectionHeading,
        nextHeading,
      };
    },
    sections() {
      const out: { index: number; title: string }[] = [];
      let before = false;
      view.state.doc.forEach((node) => {
        if (topLevelHeading(node)) out.push({ index: out.length + 1, title: node.textContent });
        else if (out.length === 0 && node.content.size > 0) before = true;
      });
      return before ? [{ index: 0, title: "" }, ...out] : out.map((s) => ({ ...s, index: s.index - 1 }));
    },
    sectionParts(scope, maxChars) {
      return partsOf(view, scope, maxChars, serialize, schema, topLevelHeading, opts.locale);
    },
    cursorSection() {
      const { doc, selection } = view.state;
      const secs = sectionRanges(doc, topLevelHeading);
      if (!secs.length) return null;
      const at = selection.from;
      let found = 0;
      secs.forEach((x, i) => {
        if (at >= x.headingFrom) found = i;
      });
      return found;
    },
    job: ai.job,
    proposals: ai.proposals,
    setAiUi: (ui) => ai.setUi(ui),
    selectionBox() {
      const { from, to, empty } = view.state.selection;
      try {
        const a = view.coordsAtPos(from);
        const b = view.coordsAtPos(to);
        return { left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: a.top, bottom: b.bottom, empty };
      } catch {
        return null;
      }
    },
    sectionSlot(laterTitles, maxBefore) {
      const doc = view.state.doc;
      const at = slotPos(doc, laterTitles);
      const index = textIndex(doc);
      let anchor: PageAnchor = { kind: "END" };
      if (at !== null && at > 0) {
        // The end of the block just before the later heading: the preview shows there.
        const $p = doc.resolve(at);
        const prev = $p.nodeBefore;
        if (prev) anchor = anchorOf(doc, at - 1, at - 1, index);
      }
      const head = at === null ? doc : doc.cut(0, at);
      const md = at === null ? serialize(doc) : at === 0 ? "" : serialize(head);
      return { anchor, before: md.slice(Math.max(0, md.length - maxBefore)) };
    },
    insertSection(markdown, laterTitles) {
      const parsed = parseMd(markdown);
      if (!parsed) return false;
      const { state } = view;
      const at = slotPos(state.doc, laterTitles);
      const tr = state.tr;
      closeHistory(tr);
      if (at === null) {
        // At the end; an empty last paragraph (the trailing plugin's) is replaced, not kept above the section.
        const last = state.doc.lastChild;
        const end = state.doc.content.size;
        if (last && last.type.name === "paragraph" && last.content.size === 0) tr.replaceWith(end - last.nodeSize, end, parsed.content);
        else tr.insert(end, parsed.content);
      } else tr.insert(at, parsed.content);
      tr.setMeta("lumen-ai-allow", true);
      try {
        view.dispatch(tr);
      } catch {
        return false;
      }
      // The person's next typing starts its own undo step.
      view.dispatch(closeHistory(view.state.tr).setMeta("addToHistory", false));
      return true;
    },
    insertAtCursor(markdown) {
      const doc = parseMd(markdown);
      if (!doc) return;
      const single = doc.childCount === 1 && doc.firstChild?.type.name === "paragraph";
      const slice = single ? new Slice(doc.firstChild!.content, 0, 0) : new Slice(doc.content, 0, 0);
      view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView());
    },
    wordCount: () => wordsOf(textIndex(view.state.doc).text, opts.locale),
    print(title) {
      // The saved look of the page (pending suggestions show the original text), alone on the sheet.
      document.getElementById("print-root")?.remove();
      const root = document.createElement("div");
      root.id = "print-root";
      root.className = "lumen-print";
      const h = document.createElement("h1");
      h.textContent = title;
      const body = view.dom.cloneNode(true) as HTMLElement;
      body.removeAttribute("contenteditable");
      body.querySelectorAll(".lumen-ai-new, .lumen-ai-job, [data-lumen-widget]").forEach((n) => n.remove());
      body.querySelectorAll("del.lumen-ai-old").forEach((d) => d.replaceWith(...Array.from(d.childNodes)));
      body.querySelectorAll("[contenteditable]").forEach((n) => n.removeAttribute("contenteditable"));
      // A header row of <th> cells goes into <thead>, so it repeats on every printed sheet.
      body.querySelectorAll("table").forEach((t) => {
        const first = t.querySelector("tr");
        if (t.tHead || !first || !first.querySelector("th") || first.querySelector("td")) return;
        t.createTHead().append(first);
      });
      root.append(h, body);
      document.body.append(root);
      const html = document.documentElement;
      html.classList.add("printing");
      const done = () => {
        html.classList.remove("printing");
        root.remove();
        window.removeEventListener("afterprint", done);
      };
      window.addEventListener("afterprint", done);
      window.print();
    },
    focus: () => view.focus(),
    tools: makeTools(view, schema, () => !readOnly, stateListeners),
    destroy() {
      listeners.clear();
      stateListeners.clear();
      root.removeEventListener("dragover", stopFiles);
      root.removeEventListener("drop", stopFiles);
      void editor.destroy();
    },
  };
  debugs.set(handle, {
    dom: view.dom,
    plainText: () => textIndex(view.state.doc).text,
    insertTextAt(offset, text) {
      const before = view.state.doc;
      const pos = posAt(textIndex(before), offset, "start");
      view.dispatch(view.state.tr.insertText(text, pos));
      return !view.state.doc.eq(before);
    },
    select(a, b) {
      const index = textIndex(view.state.doc);
      const sel = TextSelection.create(view.state.doc, posAt(index, a, "start"), posAt(index, b, "end"));
      view.dispatch(view.state.tr.setSelection(sel));
    },
    undo: () => undo(view.state, view.dispatch),
    deleteRange(a, b) {
      const index = textIndex(view.state.doc);
      view.dispatch(view.state.tr.delete(posAt(index, a, "start"), posAt(index, b, "end")));
    },
    timeParse(markdown) {
      const t0 = performance.now();
      parseMd(markdown);
      return performance.now() - t0;
    },
    addLinkMark(a, b, href) {
      const index = textIndex(view.state.doc);
      view.dispatch(view.state.tr.addMark(posAt(index, a, "start"), posAt(index, b, "end"), schema.marks.link.create({ href })));
    },
  });
  return handle;
}

export type { PageAnchor, PageEditorHandle } from "./types";
