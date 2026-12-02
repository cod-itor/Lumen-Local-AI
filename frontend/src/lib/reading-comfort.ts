"use client";

import { useSyncExternalStore } from "react";
import { ANSWER_MEASURES, ANSWER_SIZES, MEASURE, READING_KEY, ZOOM, type AnswerMeasure, type AnswerSize } from "./reading-boot";

/**
 * Reading comfort for answers: text size and line width. Stored per browser (like the chat width) and applied as two
 * CSS variables on <html> (`--answer-zoom`, `--answer-measure`), so every answer changes at once without re-rendering.
 * The answer body uses them (live-message). Nothing is sent to the server. The boot script is in lib/reading-boot.
 */
export { ANSWER_MEASURES, ANSWER_SIZES, type AnswerMeasure, type AnswerSize };
export type ReadingComfort = { size: AnswerSize; measure: AnswerMeasure };

const DEFAULT: ReadingComfort = { size: "M", measure: "FULL" };

const listeners = new Set<() => void>();
let current: ReadingComfort | null = null;

function parse(raw: string | null): ReadingComfort {
  try {
    const v = JSON.parse(raw ?? "null") as Partial<ReadingComfort> | null;
    return {
      size: ANSWER_SIZES.includes(v?.size as AnswerSize) ? (v!.size as AnswerSize) : DEFAULT.size,
      measure: ANSWER_MEASURES.includes(v?.measure as AnswerMeasure) ? (v!.measure as AnswerMeasure) : DEFAULT.measure,
    };
  } catch {
    return DEFAULT;
  }
}

function read(): ReadingComfort {
  if (current) return current;
  try {
    current = parse(localStorage.getItem(READING_KEY));
  } catch {
    current = DEFAULT;
  }
  return current;
}

function apply(r: ReadingComfort) {
  const s = document.documentElement.style;
  s.setProperty("--answer-zoom", ZOOM[r.size]);
  s.setProperty("--answer-measure", MEASURE[r.measure]);
}

export function setReadingComfort(patch: Partial<ReadingComfort>) {
  current = { ...read(), ...patch };
  apply(current);
  try {
    localStorage.setItem(READING_KEY, JSON.stringify(current));
  } catch {
    /* storage blocked: keep it for this visit */
  }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useReadingComfort(): ReadingComfort {
  return useSyncExternalStore(subscribe, read, () => DEFAULT);
}

/** The answer body's style: reads the two variables (defaults when the boot script did not run). */
export const answerStyle = { zoom: "var(--answer-zoom, 1)", maxWidth: "var(--answer-measure, none)" } as const;
