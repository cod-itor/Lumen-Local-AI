import { closeHistory } from "@milkdown/kit/prose/history";
import type { Fragment, Node as PMNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { ANCHOR_CONTEXT, type AiUi, type PageAnchor, type PageProposalDto } from "./types";

/**
 * Lumen's own ProseMirror plugin for AI work on a page (plan §2 "Stream preview and review UI"). Reached only through
 * editor.ts, which is loaded with `await import()`.
 *
 * - job: a locked target (a range, or an insert point) and a preview below it. The preview is DOM outside the
 *   document: drafts never make a transaction or an undo step. Transactions that touch the target are refused, the
 *   target is not editable, and preview updates wait while an IME composition is open.
 * - proposals: old text in <del>, new text in <ins> in a widget with Accept / Reject / Try again; accept replaces the
 *   target in one transaction (one undo step). Several at once (the parts of one action), each range locked.
 */

// ---- plain text of a document, and positions ↔ plain-text offsets --------------------------------------------------

/** Text: textblocks joined by "\n"; a hard break is "\n"; any other leaf is U+FFFC. */
type Seg =
  | { kind: "text"; t: number; pos: number; len: number }
  | { kind: "leaf"; t: number; pos: number; len: 1 }
  /** The "\n" between two blocks: `pos` = end of the previous block's content, `next` = start of the next one. */
  | { kind: "sep"; t: number; pos: number; len: 1; next: number };

export interface TextIndex {
  text: string;
  segs: Seg[];
  firstStart: number;
}

const OBJECT = "￼";

export function textIndex(doc: PMNode): TextIndex {
  const parts: string[] = [];
  const segs: Seg[] = [];
  let t = 0;
  let first = true;
  let lastEnd = 0;
  let firstStart = 1;
  doc.descendants((node, pos) => {
    if (!(node.isTextblock || (node.isBlock && node.isLeaf))) return true;
    const start = node.isTextblock ? pos + 1 : pos;
    if (first) {
      firstStart = start;
      first = false;
    } else {
      segs.push({ kind: "sep", t, pos: lastEnd, len: 1, next: start });
      parts.push("\n");
      t += 1;
    }
    if (node.isLeaf) {
      segs.push({ kind: "leaf", t, pos, len: 1 });
      parts.push(OBJECT);
      t += 1;
      lastEnd = pos + node.nodeSize;
      return false;
    }
    node.forEach((child, offset) => {
      const p = pos + 1 + offset;
      if (child.isText) {
        const len = child.text?.length ?? 0;
        segs.push({ kind: "text", t, pos: p, len });
        parts.push(child.text ?? "");
        t += len;
      } else {
        segs.push({ kind: "leaf", t, pos: p, len: 1 });
        parts.push(child.type.name === "hardbreak" ? "\n" : OBJECT);
        t += 1;
      }
    });
    lastEnd = pos + node.nodeSize - 1;
    return false;
  });
  return { text: parts.join(""), segs, firstStart };
}

function lastSegBy<K extends "t" | "pos">(segs: Seg[], key: K, value: number): Seg | null {
  let lo = 0;
  let hi = segs.length - 1;
  let found: Seg | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid][key] <= value) {
      found = segs[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** Document position of a plain-text offset. `side` decides a block boundary: the end of the block before, or the start of the next. */
export function posAt(index: TextIndex, t: number, side: "start" | "end"): number {
  const seg = lastSegBy(index.segs, "t", t);
  if (!seg) return index.firstStart;
  if (seg.kind === "sep") return t === seg.t && side === "end" ? seg.pos : seg.next;
  return seg.pos + Math.min(t - seg.t, seg.len);
}

/** Plain-text offset of a document position. */
export function offsetAt(index: TextIndex, pos: number): number {
  const seg = lastSegBy(index.segs, "pos", pos);
  if (!seg) return 0;
  if (seg.kind === "sep") return pos >= seg.next ? seg.t + 1 : seg.t;
  return seg.t + Math.min(pos - seg.pos, seg.len);
}

/** The anchor of a range or a point, built from the current document. */
export function anchorOf(doc: PMNode, from: number, to: number, index = textIndex(doc)): PageAnchor {
  const a = offsetAt(index, from);
  const b = offsetAt(index, to);
  const prefix = index.text.slice(Math.max(0, a - ANCHOR_CONTEXT), a);
  const suffix = index.text.slice(b, b + ANCHOR_CONTEXT);
  if (from === to) return { kind: "CURSOR", prefix, suffix };
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  return { kind: "RANGE", quote: index.text.slice(a, b), prefix, suffix, inline: $from.sameParent($to) };
}

/** Finds an anchor: prefix + quote + suffix must occur exactly once; otherwise null (STALE). */
export function resolveAnchor(doc: PMNode, anchor: PageAnchor, index = textIndex(doc)): { from: number; to: number } | null {
  if (anchor.kind === "END") {
    const end = endInsertPos(doc);
    return { from: end, to: end };
  }
  const quote = anchor.kind === "RANGE" ? anchor.quote : "";
  const needle = anchor.prefix + quote + anchor.suffix;
  if (!needle) return null;
  const at = index.text.indexOf(needle);
  if (at < 0 || index.text.indexOf(needle, at + 1) >= 0) return null;
  const a = at + anchor.prefix.length;
  const b = a + quote.length;
  if (anchor.kind === "CURSOR") {
    const pos = posAt(index, a, anchor.prefix ? "end" : "start");
    return { from: pos, to: pos };
  }
  return { from: posAt(index, a, "start"), to: posAt(index, b, "end") };
}

/** End of the last block with content (a trailing empty paragraph does not count). */
function endInsertPos(doc: PMNode): number {
  const last = doc.lastChild;
  if (last && last.type.name === "paragraph" && last.content.size === 0 && doc.childCount > 1) {
    return doc.content.size - last.nodeSize;
  }
  return doc.content.size;
}

// ---- plugin state ------------------------------------------------------------------------------------------------

type Target = { from: number; to: number };
type Job = Target & { id: number; label: string };
type Proposal = Target & { p: PageProposalDto };
type AiState = { job: Job | null; proposals: Proposal[]; focused: string | null };

export const aiKey = new PluginKey<AiState>("lumen-ai");
/** Our own document changes (accept) carry this meta, so the lock lets them through. */
const ALLOW = "lumen-ai-allow";
type Action = { set: Partial<AiState> };

const touches = (tr: Transaction, target: Target) => {
  const point = target.from === target.to;
  let hit = false;
  tr.mapping.maps.forEach((map, i) => {
    if (hit) return;
    // Map the target into this step's coordinates before comparing.
    const back = tr.mapping.slice(0, i);
    const from = back.map(target.from, 1);
    const to = back.map(target.to, -1);
    map.forEach((start, end) => {
      if (hit) return;
      if (point) hit = start <= from && end >= from;
      else hit = (start < to && end > from) || (start === end && start > from && start < to);
    });
  });
  return hit;
};

const mapTarget = <T extends Target>(t: T, tr: Transaction): T => {
  if (!tr.docChanged) return t;
  if (t.from === t.to) {
    const pos = tr.mapping.map(t.from, -1);
    return { ...t, from: pos, to: pos };
  }
  return { ...t, from: tr.mapping.map(t.from, 1), to: Math.max(tr.mapping.map(t.from, 1), tr.mapping.map(t.to, -1)) };
};

const overlaps = (a: Target, b: Target) => (a.from === a.to || b.from === b.to ? a.from >= b.from && a.from <= b.to : a.from < b.to && a.to > b.from);

export interface AiPluginApi {
  plugin: Plugin<AiState>;
  attach(view: EditorView): void;
  setUi(ui: AiUi): void;
  job: {
    start(anchor: PageAnchor, label: string): boolean;
    draft(text: string): void;
    clear(): void;
  };
  proposals: {
    show(p: PageProposalDto): "PLACED" | "STALE";
    accept(id: string): boolean;
    reject(id: string): void;
    focus(id: string): void;
    clear(): void;
    /** Ids of the placed proposals in document order. */
    order(): string[];
  };
}

/**
 * `parse` turns Markdown into a document with the page schema (the same sanitising parser the editor uses); `render`
 * turns a fragment of it into DOM for the suggestion (the schema's own toDOM, so links are as safe as in the page).
 */
export function createAiPlugin(
  parse: (markdown: string) => PMNode | null,
  render: (content: Fragment) => HTMLElement | DocumentFragment | null,
): AiPluginApi {
  let view: EditorView | null = null;
  let ui: AiUi | null = null;
  let jobSeq = 0;
  // The preview DOM lives outside the document; drafts write to it directly.
  let preview: { el: HTMLElement; body: HTMLElement } | null = null;
  let pendingDraft: string | null = null;

  const dispatch = (action: Action, extra?: (tr: Transaction) => void) => {
    if (!view) return;
    const tr = view.state.tr.setMeta(aiKey, action).setMeta("addToHistory", false);
    extra?.(tr);
    view.dispatch(tr);
  };
  const stateOf = () => (view ? aiKey.getState(view.state) : undefined);

  const makePreview = (label: string) => {
    const el = document.createElement("div");
    el.className = "lumen-ai-preview";
    el.setAttribute("contenteditable", "false");
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    const head = document.createElement("div");
    head.className = "lumen-ai-preview-label";
    head.textContent = label;
    const body = document.createElement("div");
    body.className = "lumen-ai-preview-body";
    el.append(head, body);
    return { el, body };
  };

  const flushDraft = () => {
    if (pendingDraft === null || !preview || view?.composing) return;
    preview.body.textContent = pendingDraft;
    pendingDraft = null;
  };

  /** The new text of a proposal: rendered with the page schema; plain text when it cannot be parsed. */
  const proposalDom = (p: PageProposalDto, focused: boolean) => {
    const inline = p.join === "INLINE";
    const el = document.createElement(inline ? "span" : "div");
    el.className = `lumen-ai-new lumen-ai-new-${inline ? "inline" : "block"}${focused ? " lumen-ai-focus" : ""}`;
    el.dataset.proposal = p.id;
    el.setAttribute("contenteditable", "false");
    el.setAttribute("role", "group");
    if (ui) el.setAttribute("aria-label", ui.label);
    el.tabIndex = -1;
    const ins = document.createElement("ins");
    ins.className = "lumen-ai-ins";
    const doc = parse(p.text);
    const single = doc && doc.childCount === 1 && doc.firstChild?.type.name === "paragraph";
    const dom = doc ? render(inline && single ? doc.firstChild!.content : doc.content) : null;
    if (dom) ins.append(dom);
    else ins.textContent = p.text;
    el.append(ins);
    if (!ui) return el;
    const notes = ui.notes(p);
    if (notes.length) {
      const n = document.createElement(inline ? "span" : "div");
      n.className = "lumen-ai-notes";
      n.textContent = notes.join(" · ");
      el.append(n);
    }
    const bar = document.createElement(inline ? "span" : "div");
    bar.className = "lumen-ai-actions";
    const add = (act: "accept" | "reject" | "retry", text: string) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `lumen-ai-btn lumen-ai-btn-${act}`;
      b.textContent = text;
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", (e) => {
        e.preventDefault();
        ui?.onAction(p.id, act);
      });
      bar.append(b);
    };
    add("accept", ui.accept);
    add("reject", ui.reject);
    if (ui.canRetry(p.id)) add("retry", ui.tryAgain);
    el.append(bar);
    return el;
  };

  const plugin = new Plugin<AiState>({
    key: aiKey,
    state: {
      init: () => ({ job: null, proposals: [], focused: null }),
      apply(tr, value) {
        const action = tr.getMeta(aiKey) as Action | undefined;
        let next: AiState = {
          job: value.job && mapTarget(value.job, tr),
          proposals: tr.docChanged ? value.proposals.map((x) => mapTarget(x, tr)) : value.proposals,
          focused: value.focused,
        };
        if (action) next = { ...next, ...action.set };
        return next;
      },
    },
    filterTransaction(tr, state) {
      if (!tr.docChanged || tr.getMeta(ALLOW)) return true;
      const s = aiKey.getState(state);
      if (!s) return true;
      if (s.job && touches(tr, s.job)) return false;
      for (const x of s.proposals) if (x.from !== x.to && touches(tr, x)) return false;
      return true;
    },
    props: {
      decorations(state) {
        const s = aiKey.getState(state);
        if (!s || (!s.job && !s.proposals.length)) return null;
        const decos: Decoration[] = [];
        if (s.job) {
          if (s.job.to > s.job.from) {
            decos.push(Decoration.inline(s.job.from, s.job.to, { class: "lumen-ai-locked", contenteditable: "false" }));
          }
          const el = preview?.el;
          if (el) decos.push(Decoration.widget(s.job.to, () => el, { key: `job-${s.job.id}`, side: 1, ignoreSelection: true, stopEvent: () => true }));
        }
        for (const { from, to, p } of s.proposals) {
          const focused = s.focused === p.id;
          if (to > from) {
            // <del>: struck through and announced as removed, never colour alone.
            decos.push(Decoration.inline(from, to, { nodeName: "del", class: "lumen-ai-old", contenteditable: "false" }));
          }
          decos.push(
            Decoration.widget(to, () => proposalDom(p, focused), {
              key: `proposal-${p.id}-${focused ? 1 : 0}`,
              side: 1,
              ignoreSelection: true,
              stopEvent: () => true,
            }),
          );
        }
        return DecorationSet.create(state.doc, decos);
      },
      handleDOMEvents: {
        compositionend: () => {
          // Held preview text lands once the person's composition is finished.
          setTimeout(flushDraft, 0);
          return false;
        },
      },
    },
  });

  const caretOutOf = (state: EditorState, t: Target, tr: Transaction) => {
    const { from, to } = state.selection;
    const inside = t.from === t.to ? false : from < t.to && to > t.from;
    if (inside) tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(t.to, tr.doc.content.size)), 1));
  };

  const api: AiPluginApi = {
    plugin,
    attach(v) {
      view = v;
    },
    setUi(next) {
      ui = next;
    },
    job: {
      start(anchor, label) {
        if (!view) return false;
        const state = view.state;
        const s = aiKey.getState(state);
        if (s?.job) return false;
        const target = resolveAnchor(state.doc, anchor);
        if (!target) return false;
        if (s?.proposals.some((x) => overlaps(x, target))) return false;
        // Never move the caret out from under an open composition: the caller tries again after it ends.
        const { from, to } = state.selection;
        if (view.composing && from <= target.to && to >= target.from) return false;
        preview = makePreview(label);
        pendingDraft = null;
        const job: Job = { ...target, id: ++jobSeq, label };
        dispatch({ set: { job } }, (tr) => {
          if (!view?.composing) caretOutOf(state, target, tr);
        });
        return true;
      },
      draft(text) {
        if (!preview) return;
        pendingDraft = text;
        flushDraft();
      },
      clear() {
        preview = null;
        pendingDraft = null;
        if (view && aiKey.getState(view.state)?.job) dispatch({ set: { job: null } });
      },
    },
    proposals: {
      show(p) {
        if (!view) return "STALE";
        const s = stateOf();
        const others = (s?.proposals ?? []).filter((x) => x.p.id !== p.id);
        const target = resolveAnchor(view.state.doc, p.anchor);
        if (!target) return "STALE";
        // A range already struck through for another suggestion, or locked by the running job, cannot take this one.
        if (others.some((x) => overlaps(x, target))) return "STALE";
        // The running job of the same part is cleared by the caller before this; another job's range is refused.
        const job = s?.job;
        if (job && overlaps(job, target)) return "STALE";
        const state = view.state;
        const proposals = [...others, { ...target, p }].sort((a, b) => a.from - b.from);
        dispatch({ set: { proposals } }, (tr) => {
          if (!view?.composing) caretOutOf(state, target, tr);
        });
        return "PLACED";
      },
      accept(id) {
        if (!view) return false;
        const s = aiKey.getState(view.state);
        const prop = s?.proposals.find((x) => x.p.id === id);
        if (!prop) return false;
        const parsed = parse(prop.p.text);
        if (!parsed) return false;
        const { state } = view;
        const tr = state.tr;
        closeHistory(tr);
        const single = parsed.childCount === 1 && parsed.firstChild?.type.name === "paragraph";
        const $from = state.doc.resolve(prop.from);
        const $to = state.doc.resolve(prop.to);
        const oneBlock = $from.sameParent($to) && $from.parent.isTextblock;
        // Whole blocks are replaced only while the range still starts / ends at their edges: text the person typed
        // next to the range in the same block (it was never locked) is kept.
        const startsBlock = $from.parentOffset === 0;
        const endsBlock = $to.parentOffset === $to.parent.content.size;
        if (single && (prop.p.join === "INLINE" || (oneBlock && !(startsBlock && endsBlock))) && (prop.from === prop.to || oneBlock)) {
          // Inline content of the one paragraph replaces the range (or goes in at the point).
          tr.replaceWith(prop.from, prop.to, parsed.firstChild!.content);
        } else if (prop.from === prop.to) {
          // A point: new blocks go after the top-level block that holds it.
          const at = $from.depth > 0 ? $from.after(1) : prop.from;
          tr.insert(at, parsed.content);
        } else if (oneBlock) {
          // A range inside one block: blocks replace that block only (a list keeps its other items), or, when the
          // person typed next to it in that block, the range alone (ProseMirror splits the block around it).
          if (startsBlock && endsBlock) tr.replaceWith($from.before($from.depth), $to.after($to.depth), parsed.content);
          else tr.replaceWith(prop.from, prop.to, parsed.content);
        } else {
          // Blocks replace the top-level blocks the range covers (a part is always whole top-level blocks); an edge
          // that no longer sits at its block's edge stays a text position.
          const from = startsBlock && $from.depth > 0 ? $from.before(1) : prop.from;
          const to = endsBlock && $to.depth > 0 ? $to.after(1) : prop.to;
          tr.replaceWith(from, to, parsed.content);
        }
        const rest = s!.proposals.filter((x) => x.p.id !== id);
        tr.setMeta(ALLOW, true).setMeta(aiKey, { set: { proposals: rest.map((x) => mapTarget(x, tr)), focused: s!.focused === id ? null : s!.focused } } satisfies Action);
        try {
          view.dispatch(tr);
        } catch {
          return false;
        }
        // Typing right after an accept starts its own undo step too.
        view.dispatch(closeHistory(view.state.tr).setMeta("addToHistory", false));
        return true;
      },
      reject(id) {
        const s = stateOf();
        if (!s?.proposals.some((x) => x.p.id === id)) return;
        dispatch({ set: { proposals: s.proposals.filter((x) => x.p.id !== id), focused: s.focused === id ? null : s.focused } });
      },
      focus(id) {
        if (stateOf()?.focused !== id) dispatch({ set: { focused: id } });
        const el = view?.dom.querySelector<HTMLElement>(`[data-proposal="${CSS.escape(id)}"]`);
        el?.scrollIntoView({ block: "center", behavior: "smooth" });
        el?.querySelector<HTMLElement>(".lumen-ai-btn-accept")?.focus({ preventScroll: true });
      },
      clear() {
        if (stateOf()?.proposals.length) dispatch({ set: { proposals: [], focused: null } });
      },
      order: () => (stateOf()?.proposals ?? []).map((x) => x.p.id),
    },
  };
  return api;
}
