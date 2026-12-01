"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useMessages } from "@/i18n/provider";
import { useHydrated } from "@/lib/use-hydrated";
import { cn } from "@/lib/utils";

export function ThemeToggle({ className }: { className?: string }) {
  const { resolvedTheme, setTheme } = useTheme();
  // The server renders the default (dark); the saved theme is only known after hydration (no mismatch).
  const isDark = !useHydrated() || resolvedTheme !== "light";
  const m = useMessages().common;

  return (
    <button
      type="button"
      aria-label={isDark ? m.switchToLight : m.switchToDark}
      onClick={() => setTheme(isDark ? "light" : "dark")}
      className={cn(
        "flex size-[30px] items-center justify-center rounded-full text-icon transition-colors hover:bg-accent hover:text-foreground",
        className,
      )}
    >
      <Sun className="hidden size-4 dark:block" strokeWidth={1.6} />
      <Moon className="size-4 dark:hidden" strokeWidth={1.6} />
    </button>
  );
}
