"use client";

import Link from "next/link";
import { Icon } from "@/components/icon";
import { Markdown } from "@/components/chat/markdown";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { focusProposal, useAsk } from "@/lib/pages/actions";
import { useInstructionError } from "@/lib/pages/chat-link";
import { useDockedPageId } from "@/lib/pages/dock";
import type { MessageDto, PageInstruction } from "@/types/api";

/** A chat answer about the docked page (meta.page INSTRUCT or ASK_TARGET): drawn here, without answer actions. */
export const isPageReply = (msg: MessageDto) =>
  msg.role === "ASSISTANT" && (msg.meta?.page?.action === "INSTRUCT" || msg.meta?.page?.action === "ASK_TARGET");

/**
 * INSTRUCT: the fixed reply and a compact card "Suggested changes to {section}" with its state (Working, Waiting for
 * you); a click shows the first suggestion on the page. ASK_TARGET: the fixed question and one chip per section; a chip
 * sends the same message again with that section as the target. No Regenerate on either.
 */
export function PageReply({ message, onPickSection }: { message: MessageDto; onPickSection?: (sectionIndex: number) => void }) {
  const ref = message.meta.page!;
  const chips = message.meta.suggestions.filter((s) => (s.type as string) === "PAGE_SECTION" && s.payload?.sectionIndex);
  return (
    <div className="flex w-full flex-col gap-3">
      {message.content && (
        <div className="text-[15px] text-foreground/90">
          <Markdown text={message.content} />
        </div>
      )}
      {ref.action === "INSTRUCT" && ref.instruction && ref.pageId && (
        <ChangeCard pageId={ref.pageId} groupId={ref.groupId ?? null} instruction={ref.instruction} messageId={message.id} />
      )}
      {ref.action === "ASK_TARGET" && chips.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {chips.map((s) => (
            <button
              key={s.payload!.sectionIndex}
              type="button"
              disabled={!onPickSection}
              onClick={() => onPickSection?.(Number(s.payload!.sectionIndex))}
              className="max-w-[260px] truncate rounded-full border border-border px-3 py-[6px] text-[12.5px] font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent"
            >
              {s.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ChangeCard({ pageId, groupId, instruction, messageId }: { pageId: string; groupId: string | null; instruction: PageInstruction; messageId: string }) {
  const m = useMessages().pages.card;
  const ask = useAsk(pageId);
  const docked = useDockedPageId() === pageId;
  const error = useInstructionError(messageId);
  const t = instruction.target;
  const section =
    t.scope === "SECTION" ? (t.sectionTitle ? `“${t.sectionTitle}”` : m.changePage)
    : t.scope === "SELECTION" ? m.changeSelection
    : t.scope === "PAGE" ? m.changePage
    : t.scope === "NEW_SECTION" ? (t.newTitle ? format(m.changeNew, { title: t.newTitle }) : m.changeNewPlain)
    : m.changeCursor;
  const mine = docked && !!groupId && ask.groupId === groupId;
  const first = mine ? ask.pending[0] : undefined;
  const state = mine && ask.running ? m.working : first ? m.waiting : null;
  const errorText = error ? m[error] : null;
  return (
    <div className="flex max-w-[480px] flex-col gap-1.5">
      <button
        type="button"
        disabled={!first}
        onClick={() => first && focusProposal(pageId, first.id)}
        className="flex items-center gap-3 rounded-[18px] bg-foreground/[0.025] p-3.5 text-left ring-1 ring-foreground/10 enabled:hover:bg-foreground/[0.05] disabled:cursor-default"
      >
        <Icon name="nav-page" size={16} />
        <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{format(m.change, { section })}</span>
        {state && (
          <span className="shrink-0 rounded-full bg-brand-blue-soft px-2 py-0.5 text-[12px] text-foreground-secondary">{state}</span>
        )}
      </button>
      {errorText && <p className="text-[12.5px] text-muted-foreground">{errorText}</p>}
    </div>
  );
}

/** Under a normal answer: "The page was not changed." (EDIT mode) or the page limit with Manage pages. */
export function PageRefNote({ message }: { message: MessageDto }) {
  const m = useMessages().pages.card;
  const action = message.role === "ASSISTANT" ? message.meta?.page?.action : undefined;
  if (action === "NOT_CHANGED") return <p className="mt-1.5 text-[12.5px] text-muted-foreground">{m.notChanged}</p>;
  if (action === "LIMIT_REACHED")
    return (
      <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[12.5px] text-muted-foreground">
        {m.limit}
        <Link href="/pages" className="font-medium text-foreground underline-offset-4 hover:underline">
          {m.managePages}
        </Link>
      </p>
    );
  return null;
}
