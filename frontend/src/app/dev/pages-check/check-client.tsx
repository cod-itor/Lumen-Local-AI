"use client";

import { useEffect, useRef, useState } from "react";
import { format } from "@/i18n/messages";
import { useLocale, useMessages } from "@/i18n/provider";
import type { PageEditorDebug } from "@/lib/pages/editor";
import type { PageEditorHandle } from "@/lib/pages/types";
import { cn } from "@/lib/utils";
import type { Result, Timings } from "./fixtures";

const SAMPLE = `# Pages editor check

Type here in **English** or *Khmer*. Links open with Ctrl or Cmd click: [Lumen](https://example.com/).

## ភាសាខ្មែរ

ថាមពលព្រះអាទិត្យ គឺជាថាមពលស្អាត។ **ខ្មែរ** និង [តំណ](https://km.wikipedia.org/)។

## Lists and a table

- one
  - two
- [ ] a task

| Year | Cost |
| :--- | ---: |
| 2026 | 10 |
`;

type Loaded = { h: PageEditorHandle; d: PageEditorDebug };

/** /dev/pages-check: mounts the page editor (loaded on demand), runs the fixtures, simulates a stream and a suggestion. */
export function PagesCheck() {
  const m = useMessages().pages.devCheck;
  const w = useMessages().pages;
  const locale = useLocale();
  const hostRef = useRef<HTMLDivElement>(null);
  const loaded = useRef<Loaded | null>(null);
  const [state, setState] = useState<"loading" | "ready" | { error: string }>("loading");
  const [running, setRunning] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [results, setResults] = useState<Result[] | null>(null);
  const [timings, setTimings] = useState<Timings | null>(null);
  const [proposal, setProposal] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [words, setWords] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let handle: PageEditorHandle | null = null;
    const host = hostRef.current;
    if (!host) return;
    (async () => {
      try {
        const mod = await import("@/lib/pages/editor");
        if (cancelled) return;
        handle = await mod.createPageEditor(host, { markdown: SAMPLE, label: m.editorLabel, locale });
        if (cancelled) return handle.destroy();
        const d = mod.debugEditor(handle);
        if (!d) throw new Error("no debug hooks");
        loaded.current = { h: handle, d };
        const h = handle;
        setWords(h.wordCount());
        h.onChange(() => setWords(h.wordCount()));
        setState("ready");
      } catch (e) {
        if (!cancelled) setState({ error: String(e) });
      }
    })();
    return () => {
      cancelled = true;
      handle?.destroy();
      loaded.current = null;
    };
    // The editor mounts once; label and locale only matter for its first render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async () => {
    const l = loaded.current;
    if (!l || !hostRef.current) return;
    setRunning(true);
    setNotice(null);
    try {
      const { runAll } = await import("./fixtures");
      const r = await runAll(l.h, l.d, hostRef.current, w.writing.here);
      setResults(r.results);
      setTimings(r.timings);
    } finally {
      l.h.setMarkdown(SAMPLE);
      setRunning(false);
    }
  };

  const stream = async () => {
    const l = loaded.current;
    if (!l) return;
    if (!l.h.job.start({ kind: "END" }, w.writing.here)) return;
    setStreaming(true);
    const text =
      "## Costs\n\nSolar panels cost less every year. A small home system pays for itself in about seven years, and batteries keep getting cheaper.";
    for (let i = 8; i <= text.length; i += 8) {
      l.h.job.draft(text.slice(0, i));
      await new Promise((r) => setTimeout(r, 60));
    }
    l.h.job.draft(text);
    l.h.job.clear();
    // The finished section arrives as an auto-accepted suggestion, as in stage 2.
    const id = `stream-${Date.now()}`;
    const now = new Date().toISOString();
    if (l.h.proposals.show({ id, pageId: "check", groupId: id, turnId: null, messageId: null, kind: "SECTION", op: null, tone: null, instruction: null, anchor: { kind: "END" }, part: null, sectionId: "s1", text, title: "Costs", join: "BLOCK", autoAccept: true, status: "PENDING", warnings: [], model: null, createdAt: now, resolvedAt: null }) === "PLACED") {
      l.h.proposals.accept(id);
    }
    setStreaming(false);
  };

  const suggest = () => {
    const l = loaded.current;
    if (!l) return;
    let sel = l.h.getSelection();
    if (sel.empty) {
      // Nothing selected: suggest a change to the first paragraph that holds text.
      const text = l.d.plainText();
      const start = text.indexOf("Type here");
      const end = text.indexOf("\n", start);
      if (start < 0) return;
      l.d.select(start, end < 0 ? text.length : end);
      sel = l.h.getSelection();
    }
    const id = `suggest-${Date.now()}`;
    const now = new Date().toISOString();
    const placed = l.h.proposals.show({
      id, pageId: "check", groupId: id, turnId: null, messageId: null, kind: "EDIT", op: "IMPROVE", tone: null, instruction: null,
      anchor: sel.anchor, part: null, sectionId: null, text: `${sel.text.trim()} (improved by Lumen)`, title: null,
      join: sel.anchor.kind === "RANGE" && sel.anchor.inline ? "INLINE" : "BLOCK", autoAccept: false, status: "PENDING", warnings: [],
      model: null, createdAt: now, resolvedAt: null,
    });
    if (placed === "PLACED") {
      setProposal(id);
      setNotice(null);
    } else setNotice(m.stale);
  };

  const decide = (accept: boolean) => {
    const l = loaded.current;
    if (!l || !proposal) return;
    if (accept) l.h.proposals.accept(proposal);
    else l.h.proposals.reject(proposal);
    setProposal(null);
  };

  const pass = results?.filter((r) => r.pass).length ?? 0;
  const fail = results ? results.length - pass : 0;
  const ready = state === "ready";
  const btn = "rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium text-foreground hover:bg-accent disabled:opacity-50";

  return (
    <main className="mx-auto flex w-full max-w-[920px] flex-col gap-5 px-4 py-8">
      <header className="flex flex-col gap-1.5">
        <h1 className="text-[22px] font-semibold">{m.title}</h1>
        <p className="text-[13.5px] text-muted-foreground">{m.intro}</p>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btn} disabled={!ready || running || streaming} onClick={() => void run()} data-check="run">
          {running ? m.running : m.run}
        </button>
        <button type="button" className={btn} disabled={!ready || running || streaming} onClick={() => void stream()} data-check="stream">
          {streaming ? m.streaming : m.stream}
        </button>
        <button type="button" className={btn} disabled={!ready || running || !!proposal} onClick={suggest} data-check="suggest">
          {m.suggestion}
        </button>
        {proposal && (
          <>
            <button type="button" className={cn(btn, "border-foreground")} onClick={() => decide(true)} data-check="accept">
              {w.suggestions.accept}
            </button>
            <button type="button" className={btn} onClick={() => decide(false)} data-check="reject">
              {w.suggestions.reject}
            </button>
          </>
        )}
        <button type="button" className={btn} disabled={!ready || running || streaming} onClick={() => loaded.current?.h.setMarkdown(SAMPLE)}>
          {m.reset}
        </button>
        <span className="ml-auto text-[12.5px] text-muted-foreground tabular-nums">{format(m.words, { n: words })}</span>
      </div>
      {notice && <p role="alert" className="text-[13px] text-destructive">{notice}</p>}

      {state === "loading" && <p role="status" className="text-[13px] text-muted-foreground">{m.loading}</p>}
      {typeof state === "object" && <p role="alert" className="text-[13px] text-destructive">{format(m.loadFailed, { reason: state.error })}</p>}
      <div ref={hostRef} className="lumen-page min-h-[280px] rounded-[16px] border border-border px-6 py-5" data-check="editor" />

      {results && (
        <section className="flex flex-col gap-2" aria-live="polite">
          <p className="text-[15px] font-semibold" data-check="summary">{format(m.summary, { pass, fail })}</p>
          {timings && (
            <p className="text-[13px] text-muted-foreground" data-check="timings">
              {format(m.timings, { parse: timings.parseMs, serialise: timings.serialiseMs })}
            </p>
          )}
          <table className="w-full table-fixed border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-border text-muted-foreground">
                <th className="w-[38%] py-1.5 pr-2 font-medium">{m.colCheck}</th>
                <th className="w-[10%] py-1.5 pr-2 font-medium">{m.colResult}</th>
                <th className="py-1.5 font-medium">{m.colDetail}</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r, i) => (
                <tr key={i} className="border-b border-border/60 align-top" data-pass={r.pass}>
                  <td className="py-1.5 pr-2">
                    <span className="text-muted-foreground">{r.group} · </span>
                    {r.name}
                  </td>
                  <td className={cn("py-1.5 pr-2 font-medium", r.pass ? "text-success-foreground" : "text-destructive")}>{r.pass ? m.pass : m.fail}</td>
                  <td className="py-1.5 font-mono text-[11.5px] break-all text-muted-foreground">{r.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </main>
  );
}
