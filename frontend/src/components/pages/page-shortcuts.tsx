"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useMessages } from "@/i18n/provider";

const isApple = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** The page's keyboard shortcuts (UI decision 3), with the undo rule for accepted suggestions. */
export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const m = useMessages().pages.shortcuts;
  const mac = isApple();
  const mod = mac ? "⌘" : "Ctrl";
  const shift = mac ? "⇧" : "Shift";
  const alt = mac ? "⌥" : "Alt";
  const rows: [string, string[]][] = [
    [m.askLumen, [mod, "J"]],
    [m.accept, [mod, "Enter"]],
    [m.reject, [mod, "⌫"]],
    [m.reject, [mod, shift, "Enter"]],
    [m.nextSuggestion, [alt, "]"]],
    [m.previousSuggestion, [alt, "["]],
    [m.stop, [mod, "."]],
    [m.save, [mod, "S"]],
    [m.toolbar, [alt, "F10"]],
    [m.bold, [mod, "B"]],
    [m.italic, [mod, "I"]],
    [m.link, [mod, "K"]],
    [m.undo, [mod, "Z"]],
    [m.redo, mac ? [mod, shift, "Z"] : [mod, "Y"]],
  ];
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{m.title}</DialogTitle>
          <DialogDescription>{m.undoNote}</DialogDescription>
        </DialogHeader>
        <dl className="flex flex-col divide-y divide-border">
          {rows.map(([label, keys]) => (
            <div key={label + keys.join("+")} className="flex items-center justify-between gap-4 py-2">
              <dt className="text-[13.5px] text-foreground">{label}</dt>
              <dd className="flex shrink-0 gap-1">
                {keys.map((k) => (
                  <kbd key={k} className="min-w-6 rounded-md border border-border bg-muted px-1.5 py-0.5 text-center font-sans text-[12px] text-foreground">
                    {k}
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
