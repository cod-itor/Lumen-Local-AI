"use client";

import { Check, Copy } from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { LandingContent } from "@/types/landing";

type Install = LandingContent["setup"]["install"];

/** A command with its own Copy button; "Copied" is shown and read out. */
function CopyButton({ text, install, className }: { text: string; install: Install; className?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  const copy = () => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        if (timer.current) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1600);
      })
      .catch(() => undefined);
  };
  return (
    <>
      <button
        type="button"
        onClick={copy}
        aria-label={install.copyLabel.replace("{command}", text)}
        className={cn(
          "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-foreground/10 px-2.5 text-[12.5px] font-medium text-foreground transition-colors hover:bg-foreground/6 focus-visible:outline-2 focus-visible:outline-offset-2",
          className,
        )}
      >
        {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
        <span>{copied ? install.copied : install.copy}</span>
      </button>
      <span role="status" className="sr-only">
        {copied ? install.copied : ""}
      </span>
    </>
  );
}

/** The install card: one line to install, then `lumen setup` and `lumen`. */
export function InstallCard({ install }: { install: Install }) {
  return (
    <div className="glass overflow-hidden rounded-2xl">
      <div aria-hidden className="flex items-center gap-1.5 border-b border-foreground/8 px-4 py-3">
        <span className="size-2.5 rounded-full bg-foreground/15" />
        <span className="size-2.5 rounded-full bg-foreground/15" />
        <span className="size-2.5 rounded-full bg-foreground/15" />
      </div>
      <div className="flex flex-col gap-4 px-4 py-5 sm:px-6">
        <p className="text-[14px] text-muted-foreground">{install.lead}</p>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
          {/* The long line wraps inside the card (never a page-wide scroll). */}
          <pre className="min-w-0 flex-1 rounded-xl bg-foreground/6 px-3 py-2.5 font-mono text-[13px] leading-[21px] break-all whitespace-pre-wrap text-foreground sm:text-[14px]">
            <code>
              <span aria-hidden className="text-muted-foreground select-none">$ </span>
              {install.oneLine}
            </code>
          </pre>
          <CopyButton text={install.oneLine} install={install} className="self-end sm:mt-1 sm:self-start" />
        </div>
        <ol className="flex flex-col gap-2.5">
          {install.steps.map((s, i) => (
            <li key={s.command} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span aria-hidden className="w-4 text-[13px] text-muted-foreground tabular-nums">
                {i + 1}.
              </span>
              <code className="rounded-md bg-foreground/6 px-2 py-1 font-mono text-[13px] font-semibold text-foreground">{s.command}</code>
              <span className="min-w-0 flex-1 text-[14px] text-muted-foreground">{s.text}</span>
              <CopyButton text={s.command} install={install} />
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

export { CopyButton };
