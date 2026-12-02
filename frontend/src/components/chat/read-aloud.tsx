"use client";

import { Square, Volume2 } from "lucide-react";
import { useEffect } from "react";
import { useMessages } from "@/i18n/provider";
import { plainForPrint } from "@/lib/chat-export";
import { stripCitations } from "@/lib/citations";
import { currentSpeakingId, speak, stopSpeaking, useSpeech, voiceFor, type SpeechLang } from "@/lib/speech";

/**
 * "Read aloud" in an answer's action row: the text as shown (Markdown and [n] markers removed), with a device voice for
 * its language. Hidden when the browser has no voice for that language. Leaving the answer (another chat, another
 * page) stops it.
 */
export function ReadAloudButton({ id, text, lang, className }: { id: string; text: string; lang: SpeechLang; className: string }) {
  const a = useMessages().app.chat.actions;
  const { speakingId, voices } = useSpeech();
  const speaking = speakingId === id;

  useEffect(
    () => () => {
      // Unmount (navigation, chat switch): stop only if this answer is the one speaking.
      if (currentSpeakingId() === id) stopSpeaking();
    },
    [id],
  );

  if (!voiceFor(voices, lang)) return null;
  const label = speaking ? a.stopReading : a.readAloud;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={speaking}
      className={className}
      onClick={() => (speaking ? stopSpeaking() : speak(id, plainForPrint(stripCitations(text)), lang))}
    >
      {speaking ? <Square size={13} aria-hidden /> : <Volume2 size={15} aria-hidden />}
    </button>
  );
}
