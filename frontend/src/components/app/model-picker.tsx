"use client";

import { Gauge, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { usableProviders, useChatModel } from "@/lib/chat-model";
import { useErrorText } from "@/lib/error-text";
import { useLastScores, useSwitchModel, whereOf, WHERE_ORDER } from "@/lib/model-switch";
import { modelLabel, useSession } from "@/lib/session";
import { openSettings } from "@/lib/settings-modal";
import { useStatus } from "@/lib/status";
import { cn } from "@/lib/utils";
import type { AppSection } from "@/types";
import type { ProviderDto } from "@/types/api";

const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * The header's model menu (always shown): every model that can answer now, where it runs, its last Model Test score,
 * a tick on the one in use; "Add or manage models" and "Test this model" at the bottom. Picking one makes it the
 * default (lib/model-switch), so the next messages of every chat use it, and says so in one line.
 * In Documents, models that cannot read documents are listed but cannot be picked.
 */
export function ModelPicker({ section }: { section: AppSection }) {
  const t = useMessages().app.topBar.picker;
  const router = useRouter();
  const session = useSession();
  const status = useStatus();
  const model = useChatModel();
  const switchModel = useSwitchModel();
  const plainError = useErrorText();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const scores = useLastScores(open);

  const current = session.provider;
  const hostChat = status.features?.hostChat ?? false;
  const ready = useMemo(() => usableProviders(session.providers, hostChat), [session.providers, hostChat]);
  const forDocs = section === "documents";
  // Ready models, this computer first; the one in use is always listed (even when it cannot answer right now).
  const rows = useMemo(() => {
    const list = current && !ready.some((p) => p.id === current.id) ? [current, ...ready] : ready;
    return [...list].sort((a, b) => WHERE_ORDER.indexOf(whereOf(a.kind)) - WHERE_ORDER.indexOf(whereOf(b.kind)));
  }, [ready, current]);

  // The one-line announcement fades after a few seconds.
  useEffect(() => {
    if (!note) return;
    const id = window.setTimeout(() => setNote(null), 4000);
    return () => window.clearTimeout(id);
  }, [note]);

  const pick = async (id: string) => {
    const p = rows.find((x) => x.id === id);
    if (!p || p.id === current?.id) return;
    try {
      await switchModel(p);
      setNote({ ok: true, text: format(t.now, { model: nameOf(p) }) });
    } catch (e) {
      setNote({ ok: false, text: `${t.failed} ${plainError(e)}` });
    }
  };

  const label = model.kind === "ready" || model.kind === "hostMissing" ? modelLabel(model.provider) : null;
  const blockedForDocs = (p: ProviderDto) => forDocs && !p.features.documents;

  return (
    <div className="relative flex items-center">
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          aria-label={label ? format(t.button, { model: label }) : t.noneButton}
          className="ml-1 flex max-w-[110px] items-center gap-[5px] rounded-[12px] px-[10px] py-[6px] transition-colors outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/60 sm:max-w-[260px]"
        >
          <span
            className={cn(
              "truncate text-[15px] font-semibold whitespace-nowrap",
              label ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {label ?? t.title}
          </span>
          <Icon name="chev" size={14} className="shrink-0 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={6} className="w-[min(340px,calc(100vw-24px))] p-1.5">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="px-2 pt-1 pb-1.5 text-[12px] font-medium text-muted-foreground">
              {t.title}
            </DropdownMenuLabel>
            {rows.length === 0 ? (
              <p className="px-2 pb-2 text-[13px] leading-[18px] text-muted-foreground">
                {t.none} {t.noneHint}
              </p>
            ) : (
              <DropdownMenuRadioGroup value={current?.id ?? ""} onValueChange={(v) => void pick(String(v))}>
                {rows.map((p) => {
                  const s = scores.get(p.id);
                  const sub = [
                    t.where[whereOf(p.kind)],
                    blockedForDocs(p) ? t.noDocuments : s ? format(t.score, { score: pct(s.score), mode: t.modes[s.mode] }) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <DropdownMenuRadioItem
                      key={p.id}
                      value={p.id}
                      disabled={blockedForDocs(p) || !ready.some((x) => x.id === p.id)}
                      className="items-start rounded-lg py-1.5 pl-2"
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-[14px] font-medium">{nameOf(p)}</span>
                        <span className="truncate text-[12px] text-muted-foreground">{sub}</span>
                      </span>
                    </DropdownMenuRadioItem>
                  );
                })}
              </DropdownMenuRadioGroup>
            )}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="rounded-lg px-2 py-1.5 text-[13.5px]" onClick={() => openSettings("models")}>
            <Plus /> {t.manage}
          </DropdownMenuItem>
          {current && (
            <DropdownMenuItem
              className="rounded-lg px-2 py-1.5 text-[13.5px]"
              onClick={() => router.push(`/test?provider=${encodeURIComponent(current.id)}`)}
            >
              <Gauge /> {t.test}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {/* "Now answering with …": one line under the picker, read out politely. */}
      <p
        role="status"
        className={cn(
          "absolute top-full left-1 z-40 mt-1 rounded-xl bg-popover px-3 py-1.5 text-[12.5px] whitespace-nowrap shadow-md ring-1 ring-foreground/10",
          !note && "sr-only",
          note && !note.ok && "text-destructive",
        )}
      >
        {note?.text ?? ""}
      </p>
    </div>
  );
}

/** The model's own name (without ":latest"); where it runs is shown beside it. */
export const nameOf = (p: ProviderDto) => p.model.replace(/:latest$/, "");
