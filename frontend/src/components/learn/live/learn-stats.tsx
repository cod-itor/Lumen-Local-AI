"use client";

import { Flame } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { format } from "@/i18n/messages";
import { useLocale, useMessages } from "@/i18n/provider";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { LearningStatsDto } from "@/types/api";

const DAYS = 84;

function todayIn(tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function shiftDay(day: string, by: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + by);
  return d.toISOString().slice(0, 10);
}

/**
 * The Learn tab's progress card (ticket 10): streak, quizzes passed this week, 12 weeks of study days and up to three
 * weak steps with "Study again". Computed by the server from quiz attempts; no model involved. `version` refetches it.
 */
export function LearnStats({ version, onStudy }: { version: string; onStudy: (pathId: string, stepId: string) => void }) {
  const m = useMessages().app.learn.stats;
  const locale = useLocale();
  const [stats, setStats] = useState<LearningStatsDto | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .get<LearningStatsDto>("/api/learning/stats")
      .then((s) => {
        if (!alive) return;
        setStats(s);
        setFailed(false);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [version]);

  const cells = useMemo(() => {
    if (!stats) return [];
    const today = todayIn(stats.timezone);
    const active = new Set(stats.activeDays);
    return Array.from({ length: DAYS }, (_, i) => {
      const day = shiftDay(today, i - (DAYS - 1));
      return { day, active: active.has(day) };
    });
  }, [stats]);

  if (failed) return <p className="px-2 text-[12px] text-muted-foreground">{m.failed}</p>;
  if (!stats) return <div className="glass h-[132px] animate-pulse rounded-[20px] motion-reduce:animate-none" aria-hidden />;

  const dateLabel = (day: string) =>
    new Date(`${day}T12:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short", timeZone: "UTC" });
  const studied = cells.filter((c) => c.active).length;

  return (
    <section aria-label={m.title} className="glass flex flex-col gap-3 rounded-[20px] p-4">
      <div className="flex flex-col gap-0.5">
        <span className="flex items-center gap-1.5 text-[14px] font-semibold text-foreground" title={m.streakHint}>
          <Flame size={15} aria-hidden className={cn(stats.streakDays > 0 ? "text-orange-foreground" : "text-subtle")} />
          {stats.streakDays > 0 ? format(m.streak, { days: stats.streakDays }) : m.noStreak}
        </span>
        <span className="text-[12px] text-muted-foreground">{format(m.passedWeek, { count: stats.quizzesPassedThisWeek })}</span>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-[11.5px] text-muted-foreground">{m.activity}</span>
        <div
          role="img"
          aria-label={`${m.activity}: ${studied}`}
          className="grid grid-flow-col grid-rows-7 gap-[3px] self-start"
        >
          {cells.map((c) => (
            <span
              key={c.day}
              title={format(c.active ? m.dayActive : m.dayIdle, { date: dateLabel(c.day) })}
              className={cn("size-[11px] rounded-[3px]", c.active ? "bg-brand-orange-strong" : "bg-foreground/8")}
            />
          ))}
        </div>
      </div>

      {stats.weakSteps.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-semibold text-muted-foreground">{m.weak}</span>
          <ul className="flex flex-col gap-1">
            {stats.weakSteps.map((w) => (
              <li key={w.stepId} className="flex items-center gap-2">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="line-clamp-1 text-[12.5px] text-foreground">
                    {format(m.weakItem, { step: w.stepTitle, score: Math.round(w.bestScore * 100) })}
                  </span>
                  <span className="line-clamp-1 text-[11px] text-subtle">{w.pathTitle}</span>
                </span>
                <button
                  type="button"
                  onClick={() => onStudy(w.pathId, w.stepId)}
                  aria-label={`${m.studyAgain}: ${w.stepTitle}`}
                  className="shrink-0 rounded-[10px] border border-border px-2.5 py-1 text-[12px] font-medium text-foreground transition-colors hover:bg-accent"
                >
                  {m.studyAgain}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
