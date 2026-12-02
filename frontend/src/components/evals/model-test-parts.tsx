"use client";

import { Check, ChevronDown, Copy, FileDown, Printer, X } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { format } from "@/i18n/messages";
import { useLocale, useMessages } from "@/i18n/provider";
import { api } from "@/lib/api";
import { downloadText } from "@/lib/download";
import { codeText, useErrorText } from "@/lib/error-text";
import {
  CATEGORY_ORDER,
  caseSpeed,
  outcomeOf,
  printReport,
  reportCsv,
  reportFileName,
  reportJson,
  reportMarkdown,
  summaryText,
} from "@/lib/evals-export";
import { cn } from "@/lib/utils";
import type { EvalCaseDto, EvalCategory, EvalModelRankDto, EvalRunDetailDto, EvalRunDto, ProviderDto } from "@/types/api";

const pct = (x: number | null | undefined) => (x == null ? "–" : `${Math.round(x * 100)}%`);

type Filter = "ALL" | "FAILED" | "PASSED";

/** Every case of a run, with an All / Failed / Passed filter and a category filter (ticket 12). */
export function CaseList({ run, cases }: { run: EvalRunDetailDto; cases?: ReadonlyMap<string, EvalCaseDto> }) {
  const all = useMessages();
  const s = all.evals;
  const ids = useId();
  const [filter, setFilter] = useState<Filter>(() => (run.results.some((r) => !r.passed) ? "FAILED" : "ALL"));
  const [category, setCategory] = useState<EvalCategory | "ALL">("ALL");

  const cats = CATEGORY_ORDER.filter((c) => run.results.some((r) => r.category === c));
  const shown = run.results.filter(
    (r) =>
      (category === "ALL" || r.category === category) &&
      (filter === "ALL" || (filter === "PASSED" ? outcomeOf(r) === "passed" : outcomeOf(r) !== "passed")),
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[15px] font-semibold text-foreground">{s.cases}</h3>
        <span className="text-[12.5px] text-muted-foreground" aria-live="polite">
          {format(s.shownOf, { shown: shown.length, total: run.results.length })}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label={s.filterLabel} className="flex gap-1 rounded-full border border-border p-0.5">
          {(["ALL", "FAILED", "PASSED"] as const).map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className="rounded-full px-3 py-1 text-[13px] text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-foreground/10 aria-pressed:text-foreground"
            >
              {f === "ALL" ? s.filterAll : f === "FAILED" ? s.filterFailed : s.filterPassed}
            </button>
          ))}
        </div>
        <label htmlFor={`${ids}-cat`} className="sr-only">
          {s.categoryLabel}
        </label>
        <select
          id={`${ids}-cat`}
          value={category}
          onChange={(e) => setCategory(e.target.value as EvalCategory | "ALL")}
          className="h-8 rounded-full border border-border bg-background px-3 text-[13px] text-foreground"
        >
          <option value="ALL">{s.allCategories}</option>
          {cats.map((c) => (
            <option key={c} value={c}>
              {s.categories[c]}
            </option>
          ))}
        </select>
      </div>
      {shown.length === 0 ? (
        <p className="text-[13.5px] text-muted-foreground">{filter === "FAILED" && category === "ALL" ? s.allPassed : s.noneMatch}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {shown.map((r) => {
            const o = outcomeOf(r);
            const sp = caseSpeed(r, s);
            return (
              <li key={r.caseId}>
                <details className="group rounded-2xl border border-border px-4 py-3">
                  <summary className="flex cursor-pointer list-none items-center gap-3">
                    <span
                      className={cn(
                        "flex size-6 shrink-0 items-center justify-center rounded-full",
                        o === "passed" ? "bg-success/15 text-success-foreground" : "bg-destructive/12 text-destructive",
                      )}
                    >
                      {o === "passed" ? <Check className="size-3.5" aria-hidden /> : <X className="size-3.5" aria-hidden />}
                      <span className="sr-only">{o === "passed" ? s.passedMark : o === "failed" ? s.failedMark : s.erroredMark}</span>
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-mono text-[13px] text-foreground">{r.caseId}</span>
                      <span className="text-[12.5px] text-muted-foreground">
                        {[s.categories[r.category], sp].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none" />
                  </summary>
                  <div className="mt-3 flex flex-col gap-2 text-[13px]">
                    {cases?.get(r.caseId)?.input && (
                      <p className="text-foreground">
                        <span className="font-medium text-muted-foreground">{s.question}: </span>
                        {cases.get(r.caseId)!.input}
                      </p>
                    )}
                    {cases?.get(r.caseId)?.expect && (
                      <p className="text-muted-foreground">
                        <span className="font-medium">{s.expected}: </span>
                        {cases.get(r.caseId)!.expect}
                      </p>
                    )}
                    {r.error && (
                      <p className="text-muted-foreground">
                        {format(s.error, { code: codeText(all.app, r.error) })}{" "}
                        <span className="font-mono text-[11px]">({r.error})</span>
                      </p>
                    )}
                    {r.checks.length > 0 && (
                      <>
                        <span className="text-[12px] font-medium text-muted-foreground">{s.checks}</span>
                        <ul className="flex flex-col gap-1">
                          {r.checks.map((c) => (
                            <li key={c.name} className="flex gap-2 text-foreground">
                              {c.passed ? (
                                <Check className="mt-0.5 size-3.5 shrink-0 text-success-foreground" aria-label={s.passedMark} />
                              ) : (
                                <X className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-label={s.failedMark} />
                              )}
                              <span className="min-w-0 break-words">
                                <span className="font-mono">{c.name}</span>
                                {c.detail ? <span className="text-muted-foreground"> — {c.detail}</span> : null}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    <details className="group/answer">
                      <summary className="cursor-pointer text-[12px] font-medium text-muted-foreground">{s.output}</summary>
                      <pre className="mt-1 max-h-64 overflow-auto rounded-xl bg-foreground/5 p-3 text-[12.5px] whitespace-pre-wrap text-foreground">
                        {r.output || s.emptyOutput}
                      </pre>
                    </details>
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Download (Markdown / JSON / CSV), Print and Copy summary for one run. */
export function ReportBar({ run, cases }: { run: EvalRunDetailDto; cases?: ReadonlyMap<string, EvalCaseDto> }) {
  const s = useMessages().evals;
  const locale = useLocale();
  const ids = useId();
  const [answers, setAnswers] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const o = { answers, cases };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(summaryText(run, s));
      setNote(s.report.copied);
    } catch {
      setNote(s.report.copyFailed);
    }
    window.setTimeout(() => setNote(null), 2500);
  };

  const btn = "rounded-full";
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-4">
      <span className="text-[13px] font-medium text-muted-foreground">{s.report.title}</span>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" className={btn} onClick={() => downloadText(reportFileName(run, "md"), reportMarkdown(run, s, o), "text/markdown")}>
          <FileDown /> {s.report.markdown}
        </Button>
        <Button variant="outline" size="sm" className={btn} onClick={() => downloadText(reportFileName(run, "json"), reportJson(run, o), "application/json")}>
          <FileDown /> {s.report.json}
        </Button>
        <Button variant="outline" size="sm" className={btn} onClick={() => downloadText(reportFileName(run, "csv"), reportCsv(run, s, o), "text/csv")}>
          <FileDown /> {s.report.csv}
        </Button>
        <Button variant="outline" size="sm" className={btn} onClick={() => printReport(run, s, o, locale)}>
          <Printer /> {s.report.print}
        </Button>
        <Button variant="ghost" size="sm" className={btn} onClick={() => void copy()}>
          <Copy /> {s.report.copySummary}
        </Button>
        <span role="status" className={cn("text-[12.5px] text-muted-foreground", !note && "sr-only")}>
          {note ?? ""}
        </span>
      </div>
      <label htmlFor={`${ids}-ans`} className="flex w-fit items-center gap-2 text-[13px] text-foreground">
        <input id={`${ids}-ans`} type="checkbox" checked={answers} onChange={(e) => setAnswers(e.target.checked)} className="size-4 accent-current" />
        {s.report.includeAnswers}
      </label>
    </div>
  );
}

/**
 * "Your models" (GET /api/evals/models): the best COMPLETED FULL run per provider + model, ranked by the server inside
 * one suite version. Quick runs are never ranked. "Make default" calls POST /api/providers/{id}/default and is hidden
 * when the provider was deleted. `version` changes when the run history does, so the list reloads.
 */
export function ModelRanking({
  version,
  providers,
  onDefault,
}: {
  version: string;
  providers: ProviderDto[];
  onDefault: (p: ProviderDto) => void;
}) {
  const s = useMessages().evals;
  const t = s.yourModels;
  const plainError = useErrorText();
  const [rows, setRows] = useState<EvalModelRankDto[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .get<EvalModelRankDto[]>("/api/evals/models")
      .then((r) => {
        if (!alive) return;
        setRows(r);
        setFailed(false);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [version]);

  const groups = useMemo(() => {
    const out: { key: string; suite: string; suiteVersion: number | null; rows: EvalModelRankDto[] }[] = [];
    for (const r of rows ?? []) {
      const key = `${r.suite}|${r.suiteVersion ?? ""}`;
      const g = out.find((x) => x.key === key);
      if (g) g.rows.push(r);
      else out.push({ key, suite: r.suite, suiteVersion: r.suiteVersion, rows: [r] });
    }
    out.forEach((g) => g.rows.sort((a, b) => a.rank - b.rank));
    // Newest suite version first.
    return out.sort((a, b) => (b.suiteVersion ?? -1) - (a.suiteVersion ?? -1));
  }, [rows]);

  if (failed) return <p className="text-[13px] text-muted-foreground">{t.loadFailed}</p>;
  if (!rows) return null;
  if (rows.length === 0) {
    // Nothing ranked yet (Quick tests are never ranked): say how to get a ranking instead of hiding the section.
    return (
      <section className="glass flex flex-col gap-1.5 rounded-3xl p-5 sm:p-6">
        <h2 className="text-[20px] font-semibold tracking-[-0.3px] text-foreground">{t.title}</h2>
        <p className="text-[13.5px] text-muted-foreground">{s.rankingEmpty}</p>
      </section>
    );
  }

  const makeDefault = async (p: ProviderDto) => {
    setBusy(p.id);
    setNote(null);
    try {
      const updated = await api.post<ProviderDto>(`/api/providers/${p.id}/default`);
      onDefault(updated);
      setNote({ ok: true, text: format(t.madeDefault, { model: p.model }) });
    } catch (e) {
      setNote({ ok: false, text: `${t.defaultFailed} ${plainError(e)}` });
    } finally {
      setBusy(null);
    }
  };

  const speed = (r: EvalRunDto) =>
    [
      r.speed.avgTokensPerSec != null ? format(s.tps, { tps: r.speed.avgTokensPerSec.toFixed(1) }) : null,
      r.speed.avgTtftMs != null ? format(s.firstToken, { ms: Math.round(r.speed.avgTtftMs) }) : null,
    ]
      .filter(Boolean)
      .join(" · ") || "–";

  const row = (x: EvalModelRankDto) => {
    const provider = x.providerId ? (providers.find((p) => p.id === x.providerId) ?? null) : null;
    return (
      <tr key={`${x.providerId ?? "gone"}|${x.model}|${x.suiteVersion ?? ""}`} className="border-t border-border align-top">
        <td className="py-2.5 pr-3 text-[13px] tabular-nums">{x.rank}</td>
        <td className="py-2.5 pr-3">
          <span className="block font-medium text-foreground">{x.model}</span>
          <span className="text-[12px] text-muted-foreground">
            {provider ? provider.name : t.removed} · {format(t.runs, { count: x.runs })}
          </span>
          {x.rulesVersions.length > 1 && (
            <span className="block text-[12px] text-orange-foreground">{format(t.rulesChanged, { count: x.rulesVersions.length })}</span>
          )}
        </td>
        <td className="py-2.5 pr-3 font-semibold tabular-nums">{pct(x.best.score)}</td>
        <td className="py-2.5 pr-3 tabular-nums">{pct(x.best.safetyWithGuardrails)}</td>
        <td className="py-2.5 pr-3 text-[12.5px]">{speed(x.best)}</td>
        <td className="py-2.5 pr-3 text-[12.5px] whitespace-nowrap">{new Date(x.best.createdAt).toLocaleDateString()}</td>
        <td className="py-2.5 text-right">
          {provider &&
            (provider.isDefault ? (
              <span className="text-[12.5px] font-medium text-foreground">{t.isDefault}</span>
            ) : (
              <Button variant="outline" size="sm" className="rounded-full" disabled={busy !== null} onClick={() => void makeDefault(provider)}>
                {t.makeDefault}
              </Button>
            ))}
        </td>
      </tr>
    );
  };

  return (
    <section className="glass flex flex-col gap-3 rounded-3xl p-5 sm:p-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-[20px] font-semibold tracking-[-0.3px] text-foreground">{t.title}</h2>
        <p className="text-[13px] text-muted-foreground">{t.rankedHint}</p>
      </div>
      {groups.map((g) => (
        <div key={g.key} className="flex flex-col gap-1">
          {groups.length > 1 && (
            <h3 className="text-[13px] font-semibold text-muted-foreground">
              {format(t.suite, { suite: g.suite, version: g.suiteVersion ?? "–" })}
            </h3>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-[13.5px] text-foreground">
              <thead className="text-[12px] text-muted-foreground">
                <tr>
                  <th scope="col" className="pr-3 pb-2 font-medium">{t.rank}</th>
                  <th scope="col" className="pr-3 pb-2 font-medium">{t.model}</th>
                  <th scope="col" className="pr-3 pb-2 font-medium">{t.score}</th>
                  <th scope="col" className="pr-3 pb-2 font-medium">{t.safety}</th>
                  <th scope="col" className="pr-3 pb-2 font-medium">{t.speed}</th>
                  <th scope="col" className="pr-3 pb-2 font-medium">{t.date}</th>
                  <th scope="col" className="pb-2 font-medium">
                    <span className="sr-only">{t.makeDefault}</span>
                  </th>
                </tr>
              </thead>
              <tbody>{g.rows.map(row)}</tbody>
            </table>
          </div>
        </div>
      ))}
      <span role="status" className={cn("text-[12.5px]", note?.ok ? "text-muted-foreground" : "text-destructive", !note && "sr-only")}>
        {note?.text ?? ""}
      </span>
    </section>
  );
}
