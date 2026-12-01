"use client";

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { toMaterial, useDocuments } from "@/lib/documents";
import { cn } from "@/lib/utils";
import { FileBadge, useMaterialMeta } from "./file-badge";

/**
 * Where a new documents chat opens: the first file's page with the picked files as a draft (`?files=`). The DOCS chat
 * itself is created with exactly these `documentIds` when the first message is sent (API_CONTRACT §6.3), so an
 * abandoned pick leaves no empty chat behind.
 */
export function docsDraftHref(ids: string[]) {
  if (ids.length === 0) return "/documents";
  return ids.length === 1 ? `/documents/${ids[0]}?files=${ids[0]}` : `/documents/${ids[0]}?files=${ids.join(",")}`;
}

/** "New chat" on the Documents tab: search, tick several ready files, start a chat answering from exactly those. */
export function NewDocsChatDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const msgs = useMessages();
  const t = msgs.app.documents.newChat;
  const docs = useDocuments();
  const meta = useMaterialMeta();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const materials = useMemo(
    () => docs.documents.map((d) => toMaterial(d, docs.progress[d.id], docs.failures[d.id])),
    [docs.documents, docs.progress, docs.failures],
  );
  const term = q.trim().toLowerCase();
  const shown = term ? materials.filter((m) => m.name.toLowerCase().includes(term)) : materials;
  // A file that stopped being ready (deleted, re-indexing) drops out of the pick.
  const chosen = picked.filter((id) => materials.some((m) => m.id === id && m.status === "ready"));

  const close = (v: boolean) => {
    onOpenChange(v);
    if (!v) {
      setQ("");
      setPicked([]);
    }
  };
  const start = () => {
    if (chosen.length === 0) return;
    // Keep the library order so the chips read the same way everywhere.
    const ids = materials.filter((m) => chosen.includes(m.id)).map((m) => m.id);
    close(false);
    router.push(docsDraftHref(ids));
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="gap-3 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t.title}</DialogTitle>
          <DialogDescription>{t.hint}</DialogDescription>
        </DialogHeader>
        {docs.unavailable ? (
          <p role="status" className="text-[13px] text-orange-foreground">
            {docs.unavailable}
          </p>
        ) : materials.length === 0 ? (
          <div className="flex flex-col items-start gap-3 py-2">
            <p className="text-[13.5px] text-muted-foreground">{t.noFiles}</p>
            <Button
              type="button"
              onClick={() => {
                close(false);
                docs.pick();
              }}
            >
              {msgs.app.documents.library.upload}
            </Button>
          </div>
        ) : (
          <>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                autoFocus
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={t.search}
                aria-label={t.search}
                className="pl-9"
              />
            </div>
            <ul className="-mx-1 flex max-h-[min(50vh,360px)] flex-col overflow-y-auto [scrollbar-width:thin]" aria-label={t.files}>
              {shown.length === 0 && <li className="px-3 py-4 text-center text-[13.5px] text-muted-foreground">{t.noMatch}</li>}
              {shown.map((m) => {
                const ready = m.status === "ready";
                const on = chosen.includes(m.id);
                const id = `new-chat-${m.id}`;
                const reason = ready ? meta(m) : m.status === "failed" ? meta(m) : `${t.preparing} · ${meta(m)}`;
                return (
                  <li key={m.id}>
                    <label
                      htmlFor={id}
                      className={cn(
                        "flex items-center gap-3 rounded-xl px-2.5 py-2 transition-colors",
                        ready ? "cursor-pointer hover:bg-accent" : "cursor-not-allowed opacity-60",
                      )}
                    >
                      <Checkbox
                        id={id}
                        checked={on}
                        disabled={!ready}
                        aria-describedby={`${id}-meta`}
                        onCheckedChange={(c) => setPicked((p) => (c ? [...p, m.id] : p.filter((x) => x !== m.id)))}
                      />
                      <FileBadge kind={m.kind} />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-[13.5px] font-medium text-foreground">{m.name}</span>
                        <span
                          id={`${id}-meta`}
                          className={cn(
                            "truncate text-[11.5px]",
                            m.status === "failed" ? "text-destructive" : ready ? "text-muted-foreground" : "text-orange-foreground",
                          )}
                        >
                          {reason}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        <DialogFooter className="items-center sm:justify-between">
          <span className="text-[12.5px] text-muted-foreground tabular-nums" aria-live="polite">
            {materials.length > 0 && !docs.unavailable ? format(t.selected, { count: chosen.length }) : ""}
          </span>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => close(false)}>
              {t.cancel}
            </Button>
            <Button type="button" disabled={chosen.length === 0 || !!docs.unavailable} onClick={start}>
              {t.start}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
