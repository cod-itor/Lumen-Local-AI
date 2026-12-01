"use client";

import { Dialog } from "@base-ui/react/dialog";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useMessages } from "@/i18n/provider";
import { closeSettings, settingsOpener, showSettingsSection, useSettingsView, type SettingsSection } from "@/lib/settings-modal";
import { cn } from "@/lib/utils";
import { navOf, SETTINGS_NAV, SettingsSectionBody } from "./settings-view";

/**
 * Settings over the app (owner: "just a modal that shows all of the settings"). Mounted once in the app shell, so
 * opening and closing it never remounts the page behind: typed text, scroll and the running session stay.
 * Wide screens: the section list on the left, one scrolling section on the right. Phones: a full-screen sheet with the
 * list first, then the section with a way back to the list.
 */
const PHONE = "(max-width: 639px)";
const subscribePhone = (f: () => void) => {
  const q = window.matchMedia(PHONE);
  q.addEventListener("change", f);
  return () => q.removeEventListener("change", f);
};

export function SettingsModal() {
  const m = useMessages();
  const s = m.settings;
  const view = useSettingsView();
  const open = view !== null;
  // A wide screen has no "list only" view: opened without a section, it shows Account.
  const section: SettingsSection = view && view !== "menu" ? view : "account";
  const active = navOf(section);
  const scrollRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const lastShown = useRef<SettingsSection>("account");
  const phone = useSyncExternalStore(subscribePhone, () => window.matchMedia(PHONE).matches, () => false);

  // A new section starts at its top.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [section]);

  // Phones swap the list and the section, so focus follows: to "All settings" in a section, to the section's item
  // in the list (never left on a control that just disappeared).
  useEffect(() => {
    if (!view) return;
    if (!window.matchMedia(PHONE).matches) return;
    if (view === "menu") {
      const item = navRef.current?.querySelector<HTMLButtonElement>(`[data-section="${navOf(lastShown.current)}"]`);
      if (item && navRef.current?.contains(document.activeElement) === false) item.focus();
    } else {
      lastShown.current = view;
      if (!scrollRef.current?.parentElement?.contains(document.activeElement)) backRef.current?.focus();
    }
  }, [view]);

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && closeSettings()}>
      <Dialog.Portal>
        <Dialog.Backdrop
          className={cn(
            "fixed inset-0 z-50 bg-black/30 dark:bg-black/50",
            "transition-opacity duration-240 ease-out data-ending-style:duration-160",
            "data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none",
          )}
        />
        <Dialog.Popup
          aria-labelledby="settings-dialog-title"
          finalFocus={() => settingsOpener() ?? true}
          className={cn(
            "fixed inset-0 z-50 m-auto flex overflow-hidden bg-background text-foreground shadow-2xl outline-none",
            "h-[min(780px,calc(100dvh-48px))] w-[min(1040px,calc(100vw-48px))] rounded-[26px] ring-1 ring-foreground/10",
            "max-sm:h-dvh max-sm:w-full max-sm:rounded-none max-sm:ring-0",
            "transition-[opacity,transform] duration-240 ease-out data-ending-style:duration-160",
            "data-starting-style:scale-[0.98] data-starting-style:opacity-0 data-ending-style:scale-[0.98] data-ending-style:opacity-0",
            "max-sm:data-starting-style:translate-y-6 max-sm:data-starting-style:scale-100 max-sm:data-ending-style:translate-y-6 max-sm:data-ending-style:scale-100",
            "motion-reduce:transition-none",
          )}
        >
          {/* Section list: always on a wide screen; on a phone only while no section is picked. */}
          <nav
            ref={navRef}
            aria-label={s.sections}
            className={cn(
              "flex w-[240px] shrink-0 flex-col gap-1 overflow-y-auto border-r border-border bg-foreground/[0.025] p-4 [scrollbar-width:thin]",
              "max-sm:w-full max-sm:border-r-0 max-sm:bg-transparent max-sm:pt-[max(16px,env(safe-area-inset-top))]",
              view !== "menu" && "max-sm:hidden",
            )}
          >
            <div className="mb-3 flex items-center justify-between gap-2 px-2 pt-1">
              <Dialog.Title id="settings-dialog-title" className="text-[20px] font-semibold tracking-[-0.4px] text-foreground">
                {s.title}
              </Dialog.Title>
              <CloseButton label={m.common.close} className="sm:hidden" />
            </div>
            <ul className="flex flex-col gap-0.5">
              {SETTINGS_NAV.map((item) => {
                // On a phone's list-only view nothing is "current" (a wide screen shows Account for "menu").
                const on = item.id === active && !(phone && view === "menu");
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      data-section={item.id}
                      aria-current={on ? "page" : undefined}
                      onClick={() => showSettingsSection(item.id)}
                      className={cn(
                        "flex h-10 w-full items-center gap-2 rounded-[12px] px-3 text-left text-[14.5px] transition-colors",
                        "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                        on ? "bg-nav-active font-medium text-foreground shadow-soft max-sm:bg-transparent max-sm:shadow-none" : "text-foreground-secondary hover:bg-accent",
                        "max-sm:h-12 max-sm:text-[15.5px]",
                      )}
                    >
                      <span className="flex-1">{s.nav[item.key]}</span>
                      <ChevronRight aria-hidden className="size-4 text-muted-foreground sm:hidden" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>

          {/* The section. */}
          <div className={cn("relative flex min-w-0 flex-1 flex-col", view === "menu" && "max-sm:hidden")}>
            <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-3 sm:absolute sm:top-3 sm:right-3 sm:z-10 sm:p-0 max-sm:pt-[max(12px,env(safe-area-inset-top))]">
              <button
                ref={backRef}
                type="button"
                onClick={() => showSettingsSection("menu")}
                className="-ml-2 flex h-9 items-center gap-1 rounded-full px-2 text-[14px] font-medium text-foreground-secondary hover:bg-accent sm:hidden"
              >
                <ChevronLeft aria-hidden className="size-4" /> {s.allSettings}
              </button>
              <CloseButton label={m.common.close} />
            </div>
            <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:thin]">
              <div key={section} className="mx-auto flex w-full max-w-[760px] flex-col gap-8 px-5 pt-4 pb-12 sm:px-10 sm:pt-10">
                <SettingsSectionBody section={section} />
              </div>
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function CloseButton({ label, className }: { label: string; className?: string }) {
  return (
    <Dialog.Close
      aria-label={label}
      className={cn(
        "flex size-9 items-center justify-center rounded-full text-icon transition-colors hover:bg-accent hover:text-foreground",
        "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
        className,
      )}
    >
      <X className="size-[18px]" aria-hidden />
    </Dialog.Close>
  );
}
