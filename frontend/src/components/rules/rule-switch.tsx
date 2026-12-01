"use client";

import { Switch } from "@base-ui/react/switch";
import { forwardRef } from "react";
import { cn } from "@/lib/utils";

/**
 * A real switch (role="switch", Space/Enter toggle) in the same look as Settings → Privacy's switch: 44 × 24 track,
 * with an invisible 44 px tall hit area for touch. Named and described by the rule row's title and description.
 */
export const RuleSwitch = forwardRef<
  HTMLElement,
  {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    readOnly?: boolean;
    labelledBy: string;
    describedBy: string;
    /** Marks the switch so the panel can focus it when it opens on one rule. */
    ruleId?: string;
  }
>(function RuleSwitch({ checked, onCheckedChange, readOnly, labelledBy, describedBy, ruleId }, ref) {
  return (
    <Switch.Root
      ref={ref}
      checked={checked}
      readOnly={readOnly}
      onCheckedChange={(v) => onCheckedChange(v)}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      data-rule-switch={ruleId}
      className={cn(
        "relative mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full outline-none",
        "transition-colors duration-160 ease-out-smooth",
        "after:absolute after:-inset-x-2 after:-inset-y-2.5 after:content-['']",
        "focus-visible:ring-3 focus-visible:ring-ring/60 focus-visible:ring-offset-2 focus-visible:ring-offset-popover",
        "data-checked:bg-primary data-unchecked:bg-foreground/22",
        // Light theme: the white thumb on the pale track is 1.7:1, so the off track gets an outline (≈3.2:1).
        "data-unchecked:inset-ring-[1.5px] data-unchecked:inset-ring-foreground/45 dark:data-unchecked:inset-ring-0",
        "data-readonly:cursor-default data-readonly:opacity-55",
      )}
    >
      <Switch.Thumb
        className={cn(
          "pointer-events-none absolute top-0.5 left-0.5 size-5 rounded-full bg-background data-unchecked:bg-white dark:data-unchecked:bg-foreground-tertiary shadow-[0_1px_3px_rgb(0_0_0/0.25)]",
          "transition-transform duration-160 ease-out-smooth data-checked:translate-x-5",
        )}
      />
    </Switch.Root>
  );
});
