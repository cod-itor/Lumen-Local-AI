"use client";

import {
  Bold,
  ChevronDown,
  Code,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  MoreHorizontal,
  Quote,
  Redo2,
  SquareCode,
  Strikethrough,
  Table,
  Undo2,
  type LucideIcon,
  Sparkles,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useMessages } from "@/i18n/provider";
import type { PageEditorHandle, PageFormatCommand, PageFormatState } from "@/lib/pages/types";
import { cn } from "@/lib/utils";

const NONE: PageFormatState = {
  block: "paragraph",
  bold: false,
  italic: false,
  strike: false,
  code: false,
  link: null,
  bulletList: false,
  orderedList: false,
  taskList: false,
  quote: false,
  codeBlock: false,
  canUndo: false,
  canRedo: false,
};

const isApple = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

type Tool = { cmd: PageFormatCommand; icon: LucideIcon; label: string; keys?: string; on?: boolean; disabled?: boolean };

/**
 * The formatting bar (FRONTEND.md §12.4): a glass pill, sticky under the header, roving focus with ←/→, Home/End.
 * When it is narrower than its content, group 5 and then group 4 fold into "More formatting". "Lumen" opens Ask Lumen.
 */
export function PageToolbar({ editor, disabled, onAsk }: { editor: PageEditorHandle | null; disabled: boolean; onAsk?: () => void }) {
  const m = useMessages().pages.toolbar;
  const [s, setS] = useState<PageFormatState>(NONE);
  const [fold, setFold] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  const mod = isApple() ? "⌘" : "Ctrl+";

  useEffect(() => {
    if (!editor) return;
    let last = "";
    const read = () => {
      const next = editor.tools.formatState();
      const key = JSON.stringify(next);
      if (key !== last) {
        last = key;
        setS(next);
      }
    };
    read();
    return editor.tools.onStateChange(read);
  }, [editor]);

  // Fold by the width the toolbar has (the paper column), not the window.
  useEffect(() => {
    const el = bar.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width;
      setFold(w >= 660 ? 0 : w >= 520 ? 1 : 2);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const off = disabled || !editor;
  const run = (cmd: PageFormatCommand) => editor?.tools.format(cmd);

  const marks: Tool[] = [
    { cmd: "bold", icon: Bold, label: m.bold, keys: `${mod}B`, on: s.bold },
    { cmd: "italic", icon: Italic, label: m.italic, keys: `${mod}I`, on: s.italic },
    { cmd: "strike", icon: Strikethrough, label: m.strike, on: s.strike },
    { cmd: "code", icon: Code, label: m.code, on: s.code },
  ];
  const lists: Tool[] = [
    { cmd: "bulletList", icon: List, label: m.bulletList, on: s.bulletList },
    { cmd: "orderedList", icon: ListOrdered, label: m.numberedList, on: s.orderedList },
    { cmd: "taskList", icon: ListChecks, label: m.taskList, on: s.taskList },
    { cmd: "quote", icon: Quote, label: m.quote, on: s.quote },
  ];
  const inserts: Tool[] = [
    { cmd: "codeBlock", icon: SquareCode, label: m.codeBlock, on: s.codeBlock },
    { cmd: "table", icon: Table, label: m.table },
    { cmd: "divider", icon: Minus, label: m.divider },
  ];
  const history: Tool[] = [
    { cmd: "undo", icon: Undo2, label: m.undo, keys: `${mod}Z`, disabled: !s.canUndo },
    { cmd: "redo", icon: Redo2, label: m.redo, keys: isApple() ? "⌘⇧Z" : "Ctrl+Y", disabled: !s.canRedo },
  ];
  const folded = [...(fold >= 2 ? lists : []), ...(fold >= 1 ? inserts : [])];

  const styles: { cmd: PageFormatCommand; label: string; cls: string }[] = [
    { cmd: "paragraph", label: m.paragraph, cls: "text-[14px]" },
    { cmd: "h2", label: m.heading, cls: "text-[18px] font-semibold" },
    { cmd: "h3", label: m.subheading, cls: "text-[16px] font-semibold" },
    { cmd: "h4", label: m.smallHeading, cls: "text-[14.5px] font-semibold" },
  ];
  const current = styles.find((x) => x.cmd === s.block)?.label ?? m.paragraph;

  // Roving focus: one button is in the tab order; arrows move between them.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      // Escape leaves the toolbar for the editor, at the same caret.
      e.preventDefault();
      editor?.focus();
      return;
    }
    const items = Array.from(bar.current?.querySelectorAll<HTMLElement>("[data-tb]:not([disabled])") ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const next = items[(to + items.length) % items.length];
    items.forEach((el) => (el.tabIndex = el === next ? 0 : -1));
    next.focus();
  };

  const button = (t: Tool, first = false) => (
    <TbButton key={t.cmd} label={t.keys ? `${t.label} (${t.keys})` : t.label} on={t.on} disabled={off || t.disabled} first={first} onClick={() => run(t.cmd)}>
      <t.icon className="size-[17px]" strokeWidth={1.8} />
    </TbButton>
  );

  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={m.label}
      aria-disabled={off || undefined}
      onKeyDown={onKey}
      className="glass flex h-[44px] max-w-full items-center gap-px overflow-x-auto overflow-y-hidden rounded-[16px] px-1 [scrollbar-width:none] pointer-coarse:h-[48px] [&::-webkit-scrollbar]:hidden"
    >
      {onAsk && (
        <>
          <button
            type="button"
            data-tb
            tabIndex={0}
            disabled={off}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onAsk}
            aria-label={`${m.askLumenFull} (${mod}J)`}
            title={`${m.askLumenFull} (${mod}J)`}
            className="flex h-8 shrink-0 items-center gap-1.5 rounded-[10px] px-2.5 text-[13.5px] font-medium pointer-coarse:h-10 text-foreground transition-colors hover:bg-accent disabled:opacity-40"
          >
            <Sparkles className="size-[15px] text-brand-blue" strokeWidth={1.9} aria-hidden />
            {m.askLumen}
          </button>
          <Divider />
        </>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          data-tb
          tabIndex={onAsk ? -1 : 0}
          disabled={off}
          aria-label={`${m.textStyle}: ${current}`}
          className="flex h-8 shrink-0 items-center gap-1 rounded-[10px] pr-2 pl-2.5 text-[13.5px] whitespace-nowrap pointer-coarse:h-10 text-foreground-secondary transition-colors hover:bg-accent disabled:opacity-40"
        >
          <span className="max-w-[110px] truncate">{current}</span>
          <ChevronDown className="size-3.5 text-icon" aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-[180px]">
          {styles.map((x) => (
            <DropdownMenuItem key={x.cmd} onClick={() => run(x.cmd)} aria-checked={s.block === x.cmd} className={cn(x.cls, s.block === x.cmd && "bg-accent")}>
              {x.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Divider />
      {marks.map((t) => button(t))}
      <LinkButton editor={editor} disabled={off} href={s.link} />
      {fold < 2 && (
        <>
          <Divider />
          {lists.map((t) => button(t))}
        </>
      )}
      {fold < 1 && (
        <>
          <Divider />
          {inserts.map((t) => button(t))}
        </>
      )}
      {folded.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            data-tb
            tabIndex={-1}
            disabled={off}
            aria-label={m.more}
            title={m.more}
            className="flex size-8 shrink-0 items-center justify-center rounded-[10px] text-icon transition-colors hover:bg-accent disabled:opacity-40 pointer-coarse:size-10"
          >
            <MoreHorizontal className="size-[17px]" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[190px]">
            {folded.map((t) => (
              <DropdownMenuItem key={t.cmd} onClick={() => run(t.cmd)} className={cn(t.on && "bg-accent")}>
                <t.icon className="size-4" />
                {t.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <Divider />
      {history.map((t) => button(t))}
    </div>
  );
}

function Divider() {
  return <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />;
}

function TbButton({
  label,
  on,
  disabled,
  first,
  onClick,
  children,
}: {
  label: string;
  on?: boolean;
  disabled?: boolean;
  first?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-tb
      tabIndex={first ? 0 : -1}
      aria-label={label}
      title={label}
      aria-pressed={on === undefined ? undefined : on}
      disabled={disabled}
      // Keep the editor's selection: the button never takes focus on click.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-[10px] text-icon transition-colors hover:bg-accent disabled:opacity-40 pointer-coarse:size-10",
        on && "bg-nav-active text-foreground shadow-soft",
      )}
    >
      {children}
    </button>
  );
}

/** Link: a small popover with an input, Apply and Remove link. Only http, https and mailto are accepted. */
function LinkButton({ editor, disabled, href }: { editor: PageEditorHandle | null; disabled: boolean; href: string | null }) {
  const m = useMessages().pages.toolbar;
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [bad, setBad] = useState(false);
  const mod = isApple() ? "⌘" : "Ctrl+";

  const apply = () => {
    if (!editor) return;
    if (!editor.tools.setLink(value)) {
      setBad(true);
      return;
    }
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (v) {
          setValue(href ?? "");
          setBad(false);
        }
      }}
    >
      <PopoverTrigger
        data-tb
        tabIndex={-1}
        disabled={disabled}
        aria-label={`${m.link} (${mod}K)`}
        title={`${m.link} (${mod}K)`}
        aria-pressed={!!href}
        onMouseDown={(e) => e.preventDefault()}
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-[10px] text-icon transition-colors hover:bg-accent disabled:opacity-40 pointer-coarse:size-10",
          href && "bg-nav-active text-foreground shadow-soft",
        )}
      >
        <Link2 className="size-[17px]" strokeWidth={1.8} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[300px] gap-2 rounded-[16px] p-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            apply();
          }}
          className="flex flex-col gap-2"
        >
          <input
            autoFocus
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setBad(false);
            }}
            placeholder={m.linkPlaceholder}
            aria-label={m.link}
            aria-invalid={bad || undefined}
            className="h-9 rounded-[10px] border border-border bg-transparent px-2.5 text-[13.5px] text-foreground outline-none placeholder:text-placeholder focus:border-foreground/40"
          />
          {bad && <p className="text-[12.5px] text-destructive">{m.linkInvalid}</p>}
          <div className="flex justify-end gap-1.5">
            {href && (
              <button
                type="button"
                onClick={() => {
                  editor?.tools.setLink(null);
                  setOpen(false);
                }}
                className="rounded-full px-3 py-1 text-[13px] text-foreground-secondary hover:bg-accent"
              >
                {m.linkRemove}
              </button>
            )}
            <button type="submit" disabled={!value.trim()} className="bg-primary-fill rounded-full px-3.5 py-1 text-[13px] font-medium disabled:opacity-40">
              {m.linkApply}
            </button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
