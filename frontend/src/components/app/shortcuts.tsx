"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useMessages } from "@/i18n/provider";
import { openSettings } from "@/lib/settings-modal";
import { useShell } from "./shell-context";

/** Fired by ⌘K / Ctrl+K; the chat sidebar opens its search dialog. */
export const SEARCH_EVENT = "lumen:search-chats";

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

function editable(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
}

type Key = "newChat" | "focusComposer" | "search" | "toggleSidebar" | "openSettings" | "help";

/** The keys of each shortcut, as shown (Mod = ⌘ on a Mac, Ctrl elsewhere). */
function keysOf(k: Key, mac: boolean): string[] {
  const mod = mac ? "⌘" : "Ctrl";
  const shift = mac ? "⇧" : "Shift";
  switch (k) {
    case "newChat":
      return [mod, shift, "O"];
    case "focusComposer":
      return [shift, "Esc"];
    case "search":
      return [mod, "K"];
    case "toggleSidebar":
      return [mod, "B"];
    case "openSettings":
      return [mod, ","];
    case "help":
      return ["?"];
  }
}

const ORDER: Key[] = ["newChat", "focusComposer", "search", "toggleSidebar", "openSettings", "help"];

/**
 * A short list of app-wide keyboard shortcuts and the "?" sheet that lists them. No command palette. ⌘B and ⌘K are left
 * to text editors (bold, link) while typing in editable text; "?" only works outside a text field.
 */
export function Shortcuts() {
  const t = useMessages().app.shortcuts;
  const router = useRouter();
  const { toggleSidebar } = useShell();
  const [open, setOpen] = useState(false);
  const [mac, setMac] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return;
      const mod = isMac() ? e.metaKey : e.ctrlKey;
      const key = e.key.toLowerCase();
      const inText = editable(e.target);
      if (mod && e.shiftKey && key === "o") {
        e.preventDefault();
        router.push("/chat");
      } else if (!mod && e.shiftKey && e.key === "Escape") {
        const box = document.querySelector<HTMLTextAreaElement>("textarea[data-composer]");
        if (box) {
          e.preventDefault();
          box.focus();
        }
      } else if (mod && !e.shiftKey && key === "k" && !inText) {
        e.preventDefault();
        window.dispatchEvent(new Event(SEARCH_EVENT));
      } else if (mod && !e.shiftKey && key === "k" && (e.target as HTMLElement).hasAttribute("data-composer")) {
        e.preventDefault();
        window.dispatchEvent(new Event(SEARCH_EVENT));
      } else if (mod && !e.shiftKey && key === "b" && !(e.target as HTMLElement | null)?.isContentEditable) {
        e.preventDefault();
        toggleSidebar();
      } else if (mod && !e.shiftKey && e.key === ",") {
        e.preventDefault();
        openSettings();
      } else if (e.key === "?" && !mod && !e.altKey && !inText) {
        e.preventDefault();
        setMac(isMac());
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, toggleSidebar]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t.title}</DialogTitle>
          <DialogDescription>{t.intro}</DialogDescription>
        </DialogHeader>
        <dl className="flex flex-col divide-y divide-border">
          {ORDER.map((k) => (
            <div key={k} className="flex items-center justify-between gap-4 py-2">
              <dt className="text-[13.5px] text-foreground">{t[k]}</dt>
              <dd className="flex shrink-0 gap-1">
                {keysOf(k, mac).map((part) => (
                  <kbd
                    key={part}
                    className="min-w-6 rounded-md border border-border bg-muted px-1.5 py-0.5 text-center font-sans text-[12px] text-foreground"
                  >
                    {part}
                  </kbd>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
