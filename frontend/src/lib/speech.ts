"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * Read aloud with the device's own voices (Web Speech API; nothing leaves the device, no download). One answer speaks
 * at a time. A language with no installed voice has no button: the browser would read Khmer with an English voice.
 */
export type SpeechLang = "en" | "km";

type State = { speakingId: string | null; voices: SpeechSynthesisVoice[] };

let state: State = { speakingId: null, voices: [] };
const listeners = new Set<() => void>();
let started = false;
let run = 0;

const supported = () => typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function start() {
  if (started || !supported()) return;
  started = true;
  const load = () => set({ voices: window.speechSynthesis.getVoices() });
  load();
  window.speechSynthesis.addEventListener("voiceschanged", load);
  window.addEventListener("pagehide", () => stopSpeaking());
}

const SERVER: State = { speakingId: null, voices: [] };

export function useSpeech(): State {
  useEffect(start, []);
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => SERVER,
  );
}

/** The best installed voice for the language: the browser's default for it, else a local one, else any. */
export function voiceFor(voices: SpeechSynthesisVoice[], lang: SpeechLang): SpeechSynthesisVoice | null {
  const match = voices.filter((v) => v.lang.toLowerCase().replace("_", "-").startsWith(lang));
  return match.find((v) => v.default) ?? match.find((v) => v.localService) ?? match[0] ?? null;
}

/**
 * Sentence-sized pieces (≤ 220 characters): some browsers stop a long utterance after about 15 seconds. Khmer ends
 * sentences with ។.
 */
export function speechChunks(text: string): string[] {
  const out: string[] = [];
  // List markers are not read out ("bullet …").
  const clean = text.replace(/^\s*(?:[•*+-]|\d+[.)])\s+/gm, "");
  for (const sentence of clean.replace(/\s+/g, " ").trim().match(/[^.!?។]+[.!?។]*\s*/g) ?? []) {
    let s = sentence.trim();
    while (s.length > 220) {
      const cut = s.lastIndexOf(" ", 220);
      const at = cut > 80 ? cut : 220;
      out.push(s.slice(0, at));
      s = s.slice(at).trim();
    }
    if (s) out.push(s);
  }
  return out;
}

/** The answer speaking right now (for cleanups, which run outside render). */
export const currentSpeakingId = () => state.speakingId;

export function stopSpeaking() {
  run++;
  if (supported()) window.speechSynthesis.cancel();
  if (state.speakingId !== null) set({ speakingId: null });
}

export function speak(id: string, text: string, lang: SpeechLang) {
  if (!supported()) return;
  stopSpeaking();
  const voice = voiceFor(state.voices, lang);
  const chunks = speechChunks(text);
  if (!voice || chunks.length === 0) return;
  const mine = run;
  set({ speakingId: id });
  chunks.forEach((chunk, i) => {
    const u = new SpeechSynthesisUtterance(chunk);
    u.voice = voice;
    u.lang = voice.lang;
    const done = () => {
      if (run === mine && i === chunks.length - 1) set({ speakingId: null });
    };
    u.onend = done;
    u.onerror = () => {
      if (run === mine) stopSpeaking();
    };
    window.speechSynthesis.speak(u);
  });
}
