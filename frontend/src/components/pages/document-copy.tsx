"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { setupErrorOf } from "@/components/app/setup-notice";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useMessages } from "@/i18n/provider";
import { useOptionalStatus } from "@/lib/status";
import { flushPage, pageNow } from "@/lib/pages/store";
import { clearCopyState, copyPageToDocuments, useCopyState, type CopyState } from "@/lib/pages/to-documents";
import type { PageSummaryDto } from "@/types/api";

/** Owner request: Pages → "Use as a source in Documents". Set false to hide every control of it. */
export const DOCUMENT_COPY = true;

type Copy = NonNullable<PageSummaryDto["documentCopy"]>;

/** The copy this tab knows best: the one just made, else the page's own field. */
function currentCopy(state: CopyState, page: Pick<PageSummaryDto, "documentCopy">): Copy | null {
  return state.phase === "done" ? state.copy : (page.documentCopy ?? null);
}

/** Out of date: the server says so, or this tab saved a newer revision since the copy was made. */
function outOfDate(copy: Copy | null, pageId: string) {
  if (!copy) return false;
  const rev = pageNow(pageId)?.revision;
  return !copy.upToDate || (rev !== undefined && rev > copy.revision);
}

export async function runCopy(page: Pick<PageSummaryDto, "id" | "documentCopy">) {
  await flushPage(page.id).catch(() => undefined);
  await copyPageToDocuments(page);
}

/** The ⋯ menu entry (page header and list row): make, update, or open the copy. */
export function DocumentCopyMenuItem({ page }: { page: Pick<PageSummaryDto, "id" | "documentCopy"> }) {
  const m = useMessages().pages.toDocuments;
  const router = useRouter();
  const state = useCopyState(page.id);
  if (!DOCUMENT_COPY) return null;
  const copy = currentCopy(state, page);
  if (state.phase === "working") return <DropdownMenuItem disabled>{m.working}</DropdownMenuItem>;
  if (copy && !outOfDate(copy, page.id))
    return (
      <DropdownMenuItem onClick={() => router.push(`/documents/${copy.documentId}`)}>{m.open}</DropdownMenuItem>
    );
  return <DropdownMenuItem onClick={() => void runCopy({ id: page.id, documentCopy: copy })}>{copy ? m.update : m.action}</DropdownMenuItem>;
}

/** The line under the page header while copying, when it is done, out of date, or refused. */
export function DocumentCopyLine({ page }: { page: Pick<PageSummaryDto, "id" | "documentCopy"> }) {
  const all = useMessages();
  const m = all.pages.toDocuments;
  const status = useOptionalStatus();
  const state = useCopyState(page.id);
  if (!DOCUMENT_COPY) return null;
  const copy = currentCopy(state, page);
  const stale = outOfDate(copy, page.id);

  let text: string | null = null;
  let tone: "muted" | "error" = "muted";
  if (state.phase === "working") text = m.working;
  else if (state.phase === "error") {
    tone = "error";
    text =
      state.reason === "off"
        ? (setupErrorOf(all.app.setup, state.error, status) ?? m.off)
        : state.reason === "quota" ? m.quota
        : state.reason === "empty" ? m.empty
        : state.reason === "failed" ? m.failed
        : state.reason === "indexing" ? m.indexing
        : state.reason === "tooBig" ? m.tooBig
        : state.reason === "rateLimited" ? m.rateLimited
        : m.generic;
  } else if (copy && stale) text = m.outOfDate;
  else if (state.phase === "done") text = state.updated ? m.updated : m.added;
  if (!text) return null;

  const btn = "rounded-full border border-border px-3 py-1 text-[12.5px] font-medium hover:bg-accent";
  return (
    <div role="status" className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[14px] bg-foreground/[0.04] px-3.5 py-2.5 text-[13px]">
      <span className={tone === "error" ? "text-destructive" : "text-foreground-secondary"}>{text}</span>
      {state.phase === "working" || (state.phase !== "error" && !stale && copy) ? null : (
        <span className="basis-full text-[12px] text-muted-foreground">{m.hint}</span>
      )}
      {copy && !stale && state.phase !== "working" && (
        <Link href={`/documents/${copy.documentId}`} className={btn}>
          {m.open}
        </Link>
      )}
      {state.phase !== "working" && (stale || state.phase === "error") && (
        <button type="button" className={btn} onClick={() => void runCopy({ id: page.id, documentCopy: copy })}>
          {copy ? m.update : m.action}
        </button>
      )}
      {(state.phase === "done" || state.phase === "error") && (
        <button type="button" onClick={() => clearCopyState(page.id)} className="ml-auto text-[12px] text-muted-foreground hover:text-foreground">
          {all.common.close}
        </button>
      )}
    </div>
  );
}
