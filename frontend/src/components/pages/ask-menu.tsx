"use client";

import { ArrowLeft, ArrowUp, ChevronRight, Sparkles } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { modelNoticeText, featureTextOf } from "@/components/app/setup-notice";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { useChatModel } from "@/lib/chat-model";
import { aiLimits, runAsk, useAsk, type AskRequest } from "@/lib/pages/actions";
import { isRunning, useRun } from "@/lib/pages/runner";
import type { PageState } from "@/lib/pages/store";
import type { PageEditorHandle, PageParts } from "@/lib/pages/types";
import { useSession } from "@/lib/session";
import { useOptionalStatus } from "@/lib/status";
import { cn } from "@/lib/utils";
import type { PageLimits, PageOp, PageTone } from "@/types/api";

/**
 * Ask Lumen (FRONTEND.md §12.5): one menu, opened by the toolbar's Lumen button, the bubble over a selection (desktop
 * only) or Cmd/Ctrl+J. With a selection it edits or translates it; without one it continues, adds a section or
 * improves the section at the caret. The footer names what Lumen will work on.
 */

// ---- open state (shared by the toolbar button, the bubble and the shortcut) -----------------------------------------

let openFor: string | null = null;
const subs = new Set<() => void>();
export function openAsk(pageId: string) {
  openFor = pageId;
  subs.forEach((f) => f());
}
export function closeAsk() {
  openFor = null;
  subs.forEach((f) => f());
}
function useAskOpen(pageId: string) {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => openFor === pageId,
    () => false,
  );
}

const KHMER = /[ក-៿᧠-᧿]/g;
const LATIN = /[A-Za-z]/g;
const mostlyKhmer = (t: string) => (t.match(KHMER)?.length ?? 0) > (t.match(LATIN)?.length ?? 0);
/** Words, also in Khmer (written without spaces between words). */
const wordsIn = (t: string) => {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    let n = 0;
    for (const s of new Intl.Segmenter(mostlyKhmer(t) ? "km" : "en", { granularity: "word" }).segment(t)) if (s.isWordLike) n++;
    return n;
  }
  return t.split(/\s+/).filter(Boolean).length;
};

/** Why every item, or the Translate items, can't run now (null = they can). */
export function useAskBlock(pageId: string, st: PageState) {
  const all = useMessages();
  const m = all.pages.askMenu;
  const model = useChatModel();
  const status = useOptionalStatus();
  const ask = useAsk(pageId);
  const run = useRun(pageId);
  const saveBad = ["offline", "failed", "signedOut", "tooBig", "quota"].includes(st.status);
  const common = ask.pending.length
    ? m.decideFirst
    : ask.running || isRunning(run)
      ? m.busy
      : saveBad
        ? m.notSaved
        : null;
  const modelText = model.kind === "loading" ? null : modelNoticeText(all.app.setup, model);
  return {
    all: common ?? (modelText ? m.noModel : null),
    translate: common ?? featureTextOf(all.app.setup, status, "translation"),
  };
}

type View = "main" | "tone" | "translate" | "addSection";
type Info = { hasSel: boolean; parts: PageParts | null; scope: string; khmer: boolean; ai: PageLimits["ai"] };

export function AskMenu({ pageId, editor, st }: { pageId: string; editor: PageEditorHandle | null; st: PageState }) {
  const open = useAskOpen(pageId);
  if (!open || !editor) return null;
  return <AskPanel pageId={pageId} editor={editor} st={st} />;
}

function AskPanel({ pageId, editor, st }: { pageId: string; editor: PageEditorHandle; st: PageState }) {
  const all = useMessages();
  const m = all.pages.askMenu;
  const { provider } = useSession();
  const block = useAskBlock(pageId, st);
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<View>("main");
  const [text, setText] = useState("");
  const [info, setInfo] = useState<Info | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | { sheet: number } | null>(null);

  // What the menu works on: measured once when it opens (a selection inside a block is widened to whole words here).
  useEffect(() => {
    let live = true;
    const sel = editor.getSelection();
    const hasSel = !sel.empty;
    const secIndex = hasSel ? null : editor.cursorSection();
    const sec = secIndex === null ? null : editor.sections()[secIndex];
    void (async () => {
      const ai = provider ? await aiLimits(provider.id) : null;
      if (!live) return;
      const parts = ai ? editor.sectionParts(hasSel ? "selection" : (secIndex ?? 0), ai.partChars) : null;
      const plain = parts?.ok ? parts.parts.map((p) => p.text).join("\n") : hasSel ? editor.getSelection().text : "";
      const n = wordsIn(hasSel ? plain || sel.text : "");
      const scope = hasSel
        ? n === 1 ? m.scopeSelectionOne : format(m.scopeSelection, { n })
        : sec ? (sec.title ? format(m.scopeSection, { title: sec.title }) : m.scopeStart) : m.scopeCursor;
      setInfo({ hasSel, parts, scope, khmer: mostlyKhmer(plain), ai });
    })();
    return () => {
      live = false;
    };
  }, [editor, provider, m]);

  // Under the selection (or the caret), inside the window.
  useLayoutEffect(() => {
    // Touch phone: a bottom sheet right above the on-screen keyboard (s5 phone rules).
    const sheet = window.matchMedia("(pointer: coarse) and (max-width: 767px)").matches;
    const vv = window.visualViewport;
    const box = editor.selectionBox();
    const w = Math.min(320, window.innerWidth - 24);
    const left = Math.max(12, Math.min((box?.left ?? window.innerWidth / 2 - w / 2), window.innerWidth - w - 12));
    const h = panel.current?.offsetHeight ?? 320;
    let top = (box?.bottom ?? 120) + 8;
    if (top + h > window.innerHeight - 12) top = Math.max(12, (box?.top ?? 120) - h - 8);
    setPos(sheet ? { sheet: vv ? Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop))) : 0 } : { left, top });
  }, [editor, view, info]);

  // Focus the input once the panel is placed (it is hidden while it measures, and a hidden input can't take focus).
  const placed = pos !== null;
  useEffect(() => {
    if (placed) input.current?.focus();
  }, [view, placed]);

  // Outside click closes; the editor keeps its selection.
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (panel.current && !panel.current.contains(e.target as Node)) closeAsk();
    };
    window.addEventListener("mousedown", down);
    return () => window.removeEventListener("mousedown", down);
  }, []);

  const close = (refocus = true) => {
    closeAsk();
    if (refocus) editor.focus();
  };

  const go = (req: AskRequest, label: string) => {
    if (!provider) return;
    close();
    void runAsk(pageId, provider, req, label);
  };

  const partsError = info?.parts && !info.parts.ok ? info.parts : null;
  const tooMuch = info?.ai && info.parts?.ok && info.parts.parts.length > info.ai.maxParts;
  const editBlock =
    block.all ??
    (info?.hasSel && info.khmer && info.ai && !info.ai.khmerEdits ? m.noKhmerRewrite : null) ??
    (partsError?.reason === "tooBig" || tooMuch
      ? format(m.tooMuch, { n: Math.round(((tooMuch ? info!.ai!.maxParts : 1) * (partsError?.cap ?? info?.ai?.partChars.EN ?? 3000)) / 6) })
      : partsError?.reason === "onlyCodeOrTables"
        ? m.noCodeOrTables
        : null);
  const transBlock = block.translate ?? (partsError ? editBlock : null);
  const writeBlock = block.all;
  const nParts = info?.parts?.ok ? info.parts.parts.length : 0;

  const edit = (op: PageOp, label: string, tone?: PageTone) => go({ kind: "EDIT", op, tone, scope: "selection" }, label);

  // Escape wherever focus is (the input is disabled while Lumen can't run, so focus may stay in the editor).
  useEffect(() => {
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      if (view !== "main") setView("main");
      else {
        closeAsk();
        editor.focus();
      }
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [view, editor]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const items = Array.from(panel.current?.querySelectorAll<HTMLElement>("[data-ask-item]:not([disabled])") ?? []);
    if (!items.length) return;
    e.preventDefault();
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "ArrowDown" ? (i + 1) % items.length : i <= 0 ? items.length - 1 : i - 1;
    items[next].focus();
  };

  const submitText = () => {
    const t = text.trim();
    if (!t) return;
    if (view === "addSection") return go({ kind: "ADD_SECTION", about: t.slice(0, 500) }, m.addSection.replace(/…$/, ""));
    if (info?.hasSel) {
      if (editBlock) return;
      return go({ kind: "EDIT", op: "CUSTOM", instruction: t.slice(0, 500), scope: "selection" }, t.slice(0, 60));
    }
    if (writeBlock) return;
    go({ kind: "ADD_SECTION", about: t.slice(0, 500) }, t.slice(0, 60));
  };

  const inputBlocked = view === "addSection" ? writeBlock : info?.hasSel ? editBlock : writeBlock;
  const placeholder = view === "addSection" ? m.addSectionPlaceholder : info?.hasSel ? m.placeholder : m.placeholderCursor;

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={all.pages.toolbar.askLumenFull}
      onKeyDown={onKey}
      style={!pos ? { visibility: "hidden" } : "sheet" in pos ? { left: 0, right: 0, bottom: pos.sheet } : { left: pos.left, top: pos.top }}
      className={cn(
        "fixed z-50 flex flex-col overflow-hidden border border-border/70 bg-popover text-popover-foreground shadow-lg",
        pos && "sheet" in pos
          ? "max-h-[70dvh] w-full overflow-y-auto rounded-t-[20px] pb-[env(safe-area-inset-bottom)] [&_[data-ask-item]]:min-h-10"
          : "w-[min(320px,calc(100vw-24px))] rounded-[18px]",
      )}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitText();
        }}
        className="flex items-center gap-1.5 border-b border-border/60 p-2"
      >
        {view !== "main" ? (
          <button type="button" onClick={() => setView("main")} aria-label={m.back} className="flex size-7 shrink-0 items-center justify-center rounded-[9px] text-icon hover:bg-accent">
            <ArrowLeft className="size-4" />
          </button>
        ) : (
          <Sparkles className="ml-1 size-4 shrink-0 text-brand-blue" aria-hidden />
        )}
        <input
          ref={input}
          data-ask-item
          value={text}
          maxLength={500}
          onChange={(e) => setText(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          disabled={!!inputBlocked}
          className="h-8 min-w-0 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-placeholder disabled:opacity-50"
        />
        <button type="submit" aria-label={m.send} title={m.send} disabled={!text.trim() || !!inputBlocked} className="bg-primary-fill flex size-7 shrink-0 items-center justify-center rounded-full disabled:opacity-30">
          <ArrowUp className="size-4" />
        </button>
      </form>

      <div role="menu" aria-label={all.pages.toolbar.askLumenFull} className="flex max-h-[50vh] flex-col overflow-y-auto p-1.5">
        {!info ? (
          <span className="px-2.5 py-2 text-[13px] text-muted-foreground">…</span>
        ) : view === "tone" ? (
          <>
            <Item onClick={() => edit("TONE", m.toneFormal, "FORMAL")} blocked={editBlock}>{m.toneFormal}</Item>
            <Item onClick={() => edit("TONE", m.toneFriendly, "FRIENDLY")} blocked={editBlock}>{m.toneFriendly}</Item>
            <Item onClick={() => edit("TONE", m.toneSimple, "SIMPLE")} blocked={editBlock}>{m.toneSimple}</Item>
            <Item onClick={() => edit("TONE", m.toneAcademic, "ACADEMIC")} blocked={editBlock}>{m.toneAcademic}</Item>
          </>
        ) : view === "translate" ? (
          <>
            <Item onClick={() => go({ kind: "TRANSLATE", target: "KM", scope: "selection" }, m.toKhmer)} blocked={transBlock}>{m.toKhmer}</Item>
            <Item onClick={() => go({ kind: "TRANSLATE", target: "EN", scope: "selection" }, m.toEnglish)} blocked={transBlock}>{m.toEnglish}</Item>
          </>
        ) : view === "addSection" ? (
          <span className="px-2.5 py-2 text-[12.5px] text-muted-foreground">{m.addSectionPlaceholder}</span>
        ) : info.hasSel ? (
          <>
            <Group>{m.groupEdit}</Group>
            <Item onClick={() => edit("IMPROVE", m.improve)} blocked={editBlock}>{m.improve}</Item>
            <Item onClick={() => edit("GRAMMAR", m.grammar)} blocked={editBlock}>{m.grammar}</Item>
            <Item onClick={() => edit("SHORTEN", m.shorten)} blocked={editBlock}>{m.shorten}</Item>
            <Item onClick={() => edit("EXPAND", m.expand)} blocked={editBlock}>{m.expand}</Item>
            <Item onClick={() => setView("tone")} blocked={editBlock} more>{m.tone}</Item>
            <Item onClick={() => setView("translate")} blocked={transBlock} more>{m.translate}</Item>
          </>
        ) : (
          <>
            <Group>{m.groupWrite}</Group>
            <Item onClick={() => go({ kind: "CONTINUE" }, m.continue)} blocked={writeBlock}>{m.continue}</Item>
            <Item onClick={() => setView("addSection")} blocked={writeBlock} more>{m.addSection}</Item>
            <Item onClick={() => go({ kind: "EDIT", op: "IMPROVE", scope: "section" }, m.improveSection)} blocked={editBlock}>{m.improveSection}</Item>
          </>
        )}
      </div>

      {info && (
        <div className="flex flex-col gap-0.5 border-t border-border/60 px-3 py-2 text-[12px] text-muted-foreground">
          <span className="truncate">{info.scope}</span>
          {nParts > 1 && !tooMuch && <span>{format(m.parts, { n: nParts })}</span>}
          {info.parts?.ok && info.parts.skipped > 0 && <span>{m.headingsKept}</span>}
          {(block.all ?? (view === "translate" ? transBlock : editBlock)) && (
            <span role="note" className="text-foreground-secondary">{view === "translate" ? transBlock : (block.all ?? editBlock)}</span>
          )}
        </div>
      )}
    </div>
  );
}

function Group({ children }: { children: ReactNode }) {
  return <span className="px-2.5 pt-1.5 pb-1 text-[11.5px] font-medium text-muted-foreground">{children}</span>;
}

function Item({ children, onClick, blocked, more }: { children: ReactNode; onClick: () => void; blocked: string | null; more?: boolean }) {
  return (
    <button
      type="button"
      role="menuitem"
      data-ask-item
      disabled={!!blocked}
      title={blocked ?? undefined}
      aria-disabled={!!blocked || undefined}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        "flex h-9 shrink-0 items-center justify-between gap-2 rounded-[10px] px-2.5 text-left text-[13.5px] outline-none hover:bg-accent focus-visible:bg-accent disabled:opacity-40 disabled:hover:bg-transparent",
      )}
    >
      <span className="truncate">{children}</span>
      {more && <ChevronRight className="size-3.5 text-icon" aria-hidden />}
    </button>
  );
}

/** Desktop only: a small "Ask Lumen" pill above a selection. */
export function AskBubble({ pageId, editor, hidden }: { pageId: string; editor: PageEditorHandle | null; hidden: boolean }) {
  const m = useMessages().pages.toolbar;
  const open = useAskOpen(pageId);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    if (!editor) return;
    const fine = window.matchMedia("(pointer: fine) and (min-width: 768px)");
    const read = () => {
      const box = editor.selectionBox();
      const focused = document.activeElement?.closest(".lumen-page-doc");
      if (!fine.matches || !box || box.empty || !focused) return setAt(null);
      setAt({ left: Math.max(8, box.left), top: Math.max(8, box.top - 40) });
    };
    const off = editor.tools.onStateChange(read);
    const blur = () => setTimeout(read, 0);
    window.addEventListener("scroll", read, true);
    document.addEventListener("focusout", blur);
    return () => {
      off();
      window.removeEventListener("scroll", read, true);
      document.removeEventListener("focusout", blur);
    };
  }, [editor]);
  if (!at || open || hidden) return null;
  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => openAsk(pageId)}
      style={{ left: at.left, top: at.top }}
      className="glass fixed z-40 flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium shadow-soft"
    >
      <Sparkles className="size-3.5 text-brand-blue" aria-hidden />
      {m.askLumenFull}
    </button>
  );
}
