"use client";

import { ThumbsDown, ThumbsUp } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { MetricsSummaryDto, ModelUsageDto } from "@/types/api";

const RANGES = [7, 30, 90] as const;
type Range = (typeof RANGES)[number];
/** Under this many answers the rates say little, so they are not shown. */
const MIN_TURNS = 10;

const pct = (n: number, total: number) => (total > 0 ? `${Math.round((n / total) * 100)}%` : "–");

/** A thin bar, drawn with plain elements; the numbers next to it carry the meaning, so it is hidden from screen readers. */
function Bar({ parts, total }: { parts: { value: number; className: string }[]; total: number }) {
  return (
    <div aria-hidden className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
      {total > 0 &&
        parts.map((p, i) =>
          p.value > 0 ? <div key={i} className={p.className} style={{ width: `${(p.value / total) * 100}%` }} /> : null,
        )}
    </div>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-[12px] text-muted-foreground">{label}</dt>
      <dd className="flex flex-col gap-1.5 text-[13px] text-foreground tabular-nums">{children}</dd>
    </div>
  );
}

function ModelCard({ m }: { m: ModelUsageDto }) {
  const s = useMessages().evals;
  const t = s.realUse;
  const kinds = useMessages().providers.kinds;
  const enough = m.turns >= MIN_TURNS;
  const g = m.grounding;
  const rate = (n: number) => format(t.rate, { count: n, total: m.turns, pct: pct(n, m.turns) });
  const speed =
    [
      m.avgTokensPerSec != null ? format(s.tps, { tps: m.avgTokensPerSec.toFixed(1) }) : null,
      m.avgTtftMs != null ? format(s.firstToken, { ms: Math.round(m.avgTtftMs) }) : null,
    ]
      .filter(Boolean)
      .join(" · ") || "–";

  return (
    <li className="flex flex-col gap-3 rounded-2xl border border-border p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <span className="block truncate font-medium text-foreground">{m.model}</span>
          <span className="text-[12px] text-muted-foreground">{kinds[m.providerKind]}</span>
        </div>
        <span className="text-[13px] font-semibold text-foreground tabular-nums">{format(t.answers, { count: m.turns })}</span>
      </div>

      {!enough && <p className="text-[12.5px] text-muted-foreground">{t.tooFew}</p>}

      <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
        <Stat label={t.speed}>{speed}</Stat>
        <Stat label={t.where}>{format(t.pipelines, { chat: m.pipelines.CHAT, rag: m.pipelines.RAG, web: m.pipelines.WEB })}</Stat>
        {enough && (
          <>
            <Stat label={t.grounded}>
              {g.checked > 0 ? (
                <>
                  <span>{format(t.groundedValue, { ...g, pct: pct(g.grounded, g.checked) })}</span>
                  <Bar
                    total={g.checked}
                    parts={[
                      { value: g.grounded, className: "bg-emerald-500" },
                      { value: g.partial, className: "bg-brand-orange" },
                      { value: g.ungrounded, className: "bg-destructive" },
                    ]}
                  />
                </>
              ) : (
                <span className="text-muted-foreground">{t.notChecked}</span>
              )}
            </Stat>
            {(
              [
                [t.abstained, m.abstained],
                [t.retries, m.structuredRetries],
                [t.failed, m.failed],
                [t.guard, m.guardActed],
              ] as const
            ).map(([label, n]) => (
              <Stat key={label} label={label}>
                <span>{rate(n)}</span>
                <Bar total={m.turns} parts={[{ value: n, className: "bg-foreground/60" }]} />
              </Stat>
            ))}
          </>
        )}
        <Stat label={t.ratings}>
          <span className="sr-only">{format(t.ratingsValue, m.feedback)}</span>
          <span aria-hidden className="flex items-center gap-4">
            <span className="inline-flex items-center gap-1.5">
              <ThumbsUp className="size-3.5" />
              {m.feedback.up}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <ThumbsDown className="size-3.5" />
              {m.feedback.down}
            </span>
          </span>
        </Stat>
      </dl>
    </li>
  );
}

/** Ticket 14: "In real use" on the Model Test page, from GET /api/metrics/summary. */
export function RealUse() {
  const t = useMessages().evals.realUse;
  const [days, setDays] = useState<Range>(30);
  const [data, setData] = useState<MetricsSummaryDto | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    const from = new Date(Date.now() - days * 86_400_000).toISOString();
    api
      .get<MetricsSummaryDto>(`/api/metrics/summary?from=${encodeURIComponent(from)}`)
      .then((r) => alive && setData(r))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [days, attempt]);

  /** Back to the loading state before the next fetch (set in the event, not in the effect). */
  const reload = useCallback((next: () => void) => {
    setData(null);
    setFailed(false);
    next();
  }, []);

  const models = data ? [...data.models].sort((a, b) => b.turns - a.turns) : [];

  return (
    <section className="glass flex flex-col gap-3 rounded-3xl p-5 sm:p-6" aria-busy={!data && !failed}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-[20px] font-semibold tracking-[-0.3px] text-foreground">{t.title}</h2>
          <p className="text-[13px] text-muted-foreground">{t.hint}</p>
        </div>
        <div role="group" aria-label={t.range} className="flex shrink-0 gap-1 rounded-full border border-border p-0.5">
          {RANGES.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => d !== days && reload(() => setDays(d))}
              className={cn(
                "rounded-full px-3 py-1 text-[12.5px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none",
                days === d ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {format(t.days, { days: d })}
            </button>
          ))}
        </div>
      </div>

      {failed ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-[13px] text-muted-foreground">{t.loadFailed}</p>
          <Button variant="outline" size="sm" className="rounded-full" onClick={() => reload(() => setAttempt((n) => n + 1))}>
            {t.retry}
          </Button>
        </div>
      ) : !data ? (
        <p className="text-[13px] text-muted-foreground" role="status">
          {t.loading}
        </p>
      ) : models.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{t.empty}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {models.map((m) => (
            <ModelCard key={`${m.providerKind}|${m.model}`} m={m} />
          ))}
        </ul>
      )}
    </section>
  );
}
