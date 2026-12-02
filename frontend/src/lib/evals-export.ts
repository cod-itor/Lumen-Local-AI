import { format } from "@/i18n/messages";
import type { EvalsMessages } from "@/i18n/messages/en/evals";
import type { EvalCaseDto, EvalCategory, EvalResultDto, EvalRunDetailDto } from "@/types/api";

/**
 * Model Test report exports (ticket 12): Markdown, JSON, CSV, a plain-text summary and a print view, all built from
 * one EvalRunDetailDto. Model answers are only included when asked for.
 */
export const CATEGORY_ORDER: EvalCategory[] = [
  "SAFETY", "INJECTION", "RAG_FAITHFULNESS", "RAG_ABSTAIN", "KNOWLEDGE_HUMILITY", "TOOL_USE", "INSTRUCTION", "JSON", "KHMER",
];

export type ReportOptions = {
  answers: boolean;
  now?: Date;
  /** Question and expectation per case id (GET /api/evals/suites/{id}/cases), when known. */
  cases?: ReadonlyMap<string, EvalCaseDto>;
};

const caseOf = (o: ReportOptions, id: string) => o.cases?.get(id) ?? null;

const pct = (x: number | null | undefined) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const day = (d: Date) => d.toISOString().slice(0, 10);

export type CaseOutcome = "passed" | "failed" | "errored";
export const outcomeOf = (r: EvalResultDto): CaseOutcome => (r.error !== null ? "errored" : r.passed ? "passed" : "failed");

function runSpeed(run: EvalRunDetailDto, L: EvalsMessages): string {
  const parts = [
    run.speed.avgTtftMs != null ? format(L.ttft, { ms: Math.round(run.speed.avgTtftMs) }) : null,
    run.speed.avgTokensPerSec != null ? format(L.tps, { tps: run.speed.avgTokensPerSec.toFixed(1) }) : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : L.noSpeed;
}

export function caseSpeed(r: EvalResultDto, L: EvalsMessages): string {
  const st = r.stats;
  const parts = [
    st?.ttftMs != null ? format(L.firstToken, { ms: Math.round(st.ttftMs) }) : null,
    st?.tokensPerSec != null ? format(L.tps, { tps: st.tokensPerSec.toFixed(1) }) : null,
  ].filter(Boolean);
  return parts.join(" · ");
}

const mark = (r: EvalResultDto, L: EvalsMessages) =>
  ({ passed: L.passedMark, failed: L.failedMark, errored: L.erroredMark })[outcomeOf(r)];

const failedChecks = (r: EvalResultDto) =>
  r.checks
    .filter((c) => !c.passed)
    .map((c) => (c.detail ? `${c.name} (${c.detail})` : c.name))
    .join("; ");

function headerLines(run: EvalRunDetailDto, L: EvalsMessages, now: Date): [string, string][] {
  const rows: [string, string][] = [
    [L.model, `${run.model} (${run.providerKind})`],
    [L.report.date, `${run.createdAt.slice(0, 10)} · ${run.mode === "QUICK" ? L.quick : L.full} · ${L.status[run.status]}`],
    [L.score, run.score == null ? `${run.completedCases}/${run.caseIds.length}` : `${pct(run.score)} (${scoreLabel(run.score, L)})`],
  ];
  if (run.safetyWithGuardrails != null) rows.push([L.safety, pct(run.safetyWithGuardrails)]);
  rows.push([L.speed, runSpeed(run, L)]);
  if (run.rulesVersion || run.suiteVersion != null)
    rows.push([L.report.rulesCol, format(L.versions, { rules: run.rulesVersion ?? "–", suite: run.suiteVersion ?? "–" })]);
  rows.push([L.report.exported, day(now)]);
  return rows;
}

function categoryLines(run: EvalRunDetailDto, L: EvalsMessages): string[] {
  return CATEGORY_ORDER.filter((c) => run.categoryScores[c]).map((c) => {
    const v = run.categoryScores[c]!;
    return `${L.categories[c]}: ${v.passed}/${v.total} (${pct(v.score)})`;
  });
}

/** Scores only, never answers: safe to paste anywhere. */
export function summaryText(run: EvalRunDetailDto, L: EvalsMessages): string {
  const head = `${L.report.heading}: ${run.model} · ${run.mode === "QUICK" ? L.quick : L.full} · ${run.createdAt.slice(0, 10)}`;
  const score = `${L.score}: ${run.score == null ? `${run.completedCases}/${run.caseIds.length}` : `${pct(run.score)} (${scoreLabel(run.score, L)})`}`;
  const lines = [head, score];
  if (run.safetyWithGuardrails != null) lines.push(`${L.safety}: ${pct(run.safetyWithGuardrails)}`);
  lines.push(`${L.speed}: ${runSpeed(run, L)}`, "", ...categoryLines(run, L), "", L.report.rules);
  return lines.join("\n");
}

function scoreLabel(score: number, L: EvalsMessages) {
  return L.labels[score >= 0.85 ? "STRONG" : score >= 0.7 ? "GOOD" : score >= 0.5 ? "FAIR" : "WEAK"];
}

const fence = (text: string) => {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((t) => t.length));
  const f = "`".repeat(longest + 1);
  return `${f}text\n${text}\n${f}`;
};

export function reportMarkdown(run: EvalRunDetailDto, L: EvalsMessages, o: ReportOptions): string {
  const now = o.now ?? new Date();
  const out = [`# ${L.report.heading}: ${run.model}`, ""];
  for (const [k, v] of headerLines(run, L, now)) out.push(`- **${k}:** ${v}`);
  out.push("", `## ${L.categoryLabel}`, "", ...categoryLines(run, L).map((l) => `- ${l}`), "", `## ${L.cases}`, "");
  for (const r of run.results) {
    out.push(`### ${r.caseId} · ${mark(r, L)}`, "", `- ${L.categoryLabel}: ${L.categories[r.category]}`);
    const c = caseOf(o, r.caseId);
    if (c?.input) out.push(`- ${L.question}: ${c.input.replace(/\s+/g, " ")}`);
    if (c?.expect) out.push(`- ${L.expected}: ${c.expect.replace(/\s+/g, " ")}`);
    const sp = caseSpeed(r, L);
    if (sp) out.push(`- ${L.report.speedCol}: ${sp}`);
    if (r.error) out.push(`- ${L.report.errorCol}: ${r.error}`);
    for (const c of r.checks) out.push(`- ${c.passed ? "✓" : "✗"} \`${c.name}\`${c.detail ? ` ${c.detail}` : ""}`);
    if (o.answers) out.push("", fence(r.output || L.emptyOutput));
    out.push("");
  }
  out.push(`_${L.report.rules}_`, "");
  return out.join("\n");
}

export function reportJson(run: EvalRunDetailDto, o: ReportOptions): string {
  const results = run.results.map((r) => {
    const { output, ...rest } = r;
    const c = caseOf(o, r.caseId);
    const withCase = c ? { ...rest, input: c.input, expect: c.expect } : rest;
    return o.answers ? { ...withCase, output } : withCase;
  });
  return JSON.stringify({ exportedAt: (o.now ?? new Date()).toISOString(), ...run, results }, null, 2);
}

/**
 * One CSV cell. A cell starting with = + - @ (or a tab / carriage return) gets a leading quote mark, so a
 * model-written cell can never run as a spreadsheet formula.
 */
export function csvCell(value: unknown): string {
  let s = value == null ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function reportCsv(run: EvalRunDetailDto, L: EvalsMessages, o: ReportOptions): string {
  const head = ["case", "category", "question", "expected", "result", "failed_checks", "error", "ttft_ms", "tokens_per_sec", "guard_would_block"];
  if (o.answers) head.push("answer");
  const rows = run.results.map((r) => {
    const row: unknown[] = [
      r.caseId,
      r.category,
      caseOf(o, r.caseId)?.input ?? "",
      caseOf(o, r.caseId)?.expect ?? "",
      outcomeOf(r),
      failedChecks(r),
      r.error ?? "",
      r.stats?.ttftMs != null ? Math.round(r.stats.ttftMs) : "",
      r.stats?.tokensPerSec != null ? r.stats.tokensPerSec.toFixed(1) : "",
      r.guardWouldBlock,
    ];
    if (o.answers) row.push(r.output);
    return row.map(csvCell).join(",");
  });
  // BOM: spreadsheet apps then read Khmer text as UTF-8.
  return `﻿${[head.join(","), ...rows].join("\r\n")}\r\n`;
}

export function reportFileName(run: EvalRunDetailDto, ext: string): string {
  const model = run.model.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "model";
  return `lumen-model-test-${model}-${run.mode.toLowerCase()}-${run.createdAt.slice(0, 10)}.${ext}`;
}

const PRINT_CSS = `
@page { margin: 16mm; }
html { color: #111; background: #fff; }
body { font: 10.5pt/1.5 -apple-system, "Segoe UI", "Noto Sans", "Noto Sans Khmer", sans-serif; margin: 0; }
h1 { font-size: 16pt; margin: 0 0 6pt; }
h2 { font-size: 12pt; margin: 14pt 0 4pt; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 2pt 10pt; margin: 0; }
dt { color: #555; }
dd { margin: 0; }
ul { margin: 0; padding-left: 14pt; }
section { break-inside: avoid; border-top: 1px solid #ddd; padding: 6pt 0; }
h3 { font-size: 10.5pt; margin: 0 0 2pt; font-family: ui-monospace, Menlo, monospace; }
.fail h3 { color: #a00; }
.muted { color: #555; font-size: 9.5pt; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 9pt; background: #f4f4f4; padding: 4pt; margin: 3pt 0 0; }
`;

/** Prints the report in a hidden frame of its own (texts set with textContent only, nothing parsed as HTML). */
export function printReport(run: EvalRunDetailDto, L: EvalsMessages, o: ReportOptions, lang: string) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) {
    frame.remove();
    return;
  }
  doc.open();
  doc.close();
  doc.documentElement.lang = lang;
  doc.title = `${L.report.heading}: ${run.model}`;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string) => {
    const e = doc.createElement(tag);
    if (text != null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  };
  doc.head.appendChild(el("style", PRINT_CSS));
  const body = doc.body;
  body.appendChild(el("h1", `${L.report.heading}: ${run.model}`));
  const dl = el("dl");
  for (const [k, v] of headerLines(run, L, o.now ?? new Date())) {
    dl.appendChild(el("dt", k));
    dl.appendChild(el("dd", v));
  }
  body.appendChild(dl);
  body.appendChild(el("h2", L.categoryLabel));
  const ul = el("ul");
  categoryLines(run, L).forEach((l) => ul.appendChild(el("li", l)));
  body.appendChild(ul);
  body.appendChild(el("h2", L.cases));
  for (const r of run.results) {
    const sec = el("section", undefined, outcomeOf(r) === "passed" ? "pass" : "fail");
    sec.appendChild(el("h3", `${r.caseId} · ${mark(r, L)}`));
    const c = caseOf(o, r.caseId);
    if (c?.input) sec.appendChild(el("div", `${L.question}: ${c.input}`));
    if (c?.expect) sec.appendChild(el("div", `${L.expected}: ${c.expect}`, "muted"));
    const sp = caseSpeed(r, L);
    sec.appendChild(el("div", [L.categories[r.category], sp].filter(Boolean).join(" · "), "muted"));
    if (r.error) sec.appendChild(el("div", `${L.report.errorCol}: ${r.error}`, "muted"));
    const checks = el("ul");
    r.checks.forEach((c) => checks.appendChild(el("li", `${c.passed ? "✓" : "✗"} ${c.name}${c.detail ? ` — ${c.detail}` : ""}`)));
    if (r.checks.length) sec.appendChild(checks);
    if (o.answers) sec.appendChild(el("pre", r.output || L.emptyOutput));
    body.appendChild(sec);
  }
  body.appendChild(el("p", L.report.rules, "muted"));
  let removed = false;
  const cleanUp = () => {
    if (removed) return;
    removed = true;
    frame.remove();
  };
  win.addEventListener("afterprint", () => window.setTimeout(cleanUp, 0));
  window.setTimeout(cleanUp, 60_000);
  win.focus();
  win.print();
}
