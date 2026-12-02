"use client";

import { X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/icon";
import { QuizCard } from "@/components/learn/quiz-card";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { api } from "@/lib/api";
import type { MistakeDto, MistakesDto } from "@/types/api";
import type { QuizQuestion } from "@/types/learn";

const btnGhost =
  "rounded-[12px] border border-border px-4 py-[8px] text-[13px] font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-40";

/** Fisher–Yates on a copy. */
function shuffled<T>(list: T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** A mistake as a QuizCard question, options in a new order. Graded here only: no submit, no step unlocked. */
function practiceQuestion(m: MistakeDto, n: number): QuizQuestion {
  const options = shuffled(m.options.map((label, i) => ({ id: String(i), label })));
  return { id: `${m.quizId}-${n}`, prompt: m.question, options, correctOptionId: String(m.answerIndex), explanation: m.explanation };
}

/**
 * "My mistakes" under a path (ticket 10): wrong answers of submitted quizzes, grouped by step, with the right answer,
 * the explanation and the lesson's own sentence. `version` changes after each quiz, so the list reloads.
 */
export function Mistakes({ pathId, version }: { pathId: string; version: string }) {
  const m = useMessages().app.learn.mistakes;
  const [data, setData] = useState<MistakeDto[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [practising, setPractising] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .get<MistakesDto>(`/api/learning-paths/${pathId}/mistakes`)
      .then((d) => {
        if (!alive) return;
        setData(d.items);
        setFailed(false);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [pathId, version, reload]);

  const groups = useMemo(() => {
    const out: { key: string; position: number; title: string; items: MistakeDto[] }[] = [];
    for (const it of data ?? []) {
      const g = out.find((x) => x.key === it.stepId);
      if (g) g.items.push(it);
      else out.push({ key: it.stepId, position: it.stepPosition, title: it.stepTitle, items: [it] });
    }
    return out.sort((a, b) => a.position - b.position);
  }, [data]);

  return (
    <section aria-labelledby={`mistakes-${pathId}`} className="glass mt-6 flex flex-col gap-3 rounded-[24px] p-[18px]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 id={`mistakes-${pathId}`} className="text-[16px] font-semibold text-foreground">
            {m.title}
          </h2>
          <p className="text-[12.5px] text-muted-foreground">{m.hint}</p>
        </div>
        {data && data.length > 0 && !practising && (
          <button type="button" className={btnGhost} onClick={() => setPractising(true)}>
            {m.practise}
          </button>
        )}
      </div>

      {failed ? (
        <div className="flex items-center gap-3">
          <p role="alert" className="text-[13px] text-danger">
            {m.failed}
          </p>
          <button type="button" className={btnGhost} onClick={() => setReload((n) => n + 1)}>
            {m.retry}
          </button>
        </div>
      ) : data === null ? (
        <p className="text-[13px] text-muted-foreground">{m.loading}</p>
      ) : data.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{m.empty}</p>
      ) : practising ? (
        <Practice items={data} onClose={() => setPractising(false)} />
      ) : (
        <div className="flex flex-col gap-4">
          {groups.map((g) => (
            <div key={g.key} className="flex flex-col gap-2">
              <h3 className="text-[13px] font-semibold text-foreground">
                {format(m.stepLabel, { position: g.position, title: g.title })}
              </h3>
              <ol className="flex flex-col gap-3">
                {g.items.map((it, i) => (
                  <li key={`${it.quizId}-${i}`} className="flex flex-col gap-1 border-t border-border pt-3 first:border-t-0 first:pt-0">
                    <span className="text-[14px] font-medium text-foreground">{it.question}</span>
                    {it.chosenIndex !== null && it.options[it.chosenIndex] !== undefined && (
                      <span className="flex items-start gap-1.5 text-[13px] text-muted-foreground">
                        <X size={14} className="mt-0.5 shrink-0 text-danger" aria-hidden />
                        <span>
                          {m.yourAnswer} {it.options[it.chosenIndex]}
                        </span>
                      </span>
                    )}
                    <span className="flex items-start gap-1.5 text-[13px] text-foreground">
                      <Icon name="learn-check-md" size={14} className="mt-0.5 shrink-0 text-success-foreground" />
                      <span>
                        {m.rightAnswer} {it.options[it.answerIndex]}
                      </span>
                    </span>
                    {it.explanation && <span className="pl-5 text-[13px] text-muted-foreground">{it.explanation}</span>}
                    {it.evidence && (
                      <span className="pl-5 text-[12.5px] text-subtle italic">
                        {m.fromLesson} “{it.evidence}”
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function Practice({ items, onClose }: { items: MistakeDto[]; onClose: () => void }) {
  const m = useMessages().app.learn.mistakes;
  const [round, setRound] = useState(0);
  const questions = useMemo(() => shuffled(items).map((it, i) => practiceQuestion(it, round * 1000 + i)), [items, round]);
  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);

  // Clamped: the card leaving on screen keeps its Next button for a moment, and a second press must not run past the end.
  const at = Math.min(index, questions.length - 1);
  const q = questions[at];
  const correct = questions.filter((x) => picked[x.id] === x.correctOptionId).length;
  const last = at === questions.length - 1;

  const again = () => {
    setRound((r) => r + 1);
    setIndex(0);
    setPicked({});
    setDone(false);
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[12.5px] text-muted-foreground">{m.practiseNote}</p>
      {done ? (
        <div className="flex flex-col items-start gap-3">
          <p role="status" className="text-[15px] font-semibold text-foreground">
            {format(m.practiseDone, { correct, total: questions.length })}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnGhost} onClick={again}>
              {m.again}
            </button>
            <button type="button" className={btnGhost} onClick={onClose}>
              {m.close}
            </button>
          </div>
        </div>
      ) : (
        <>
          <QuizCard
            question={q}
            index={at}
            total={questions.length}
            selectedOptionId={picked[q.id]}
            nextLabel={last ? m.finish : m.next}
            onSelect={(id) => setPicked((p) => (p[q.id] ? p : { ...p, [q.id]: id }))}
            onNext={() => (last ? setDone(true) : setIndex((i) => Math.min(i + 1, questions.length - 1)))}
          />
          <button type="button" className={`${btnGhost} self-start`} onClick={onClose}>
            {m.close}
          </button>
        </>
      )}
    </div>
  );
}
