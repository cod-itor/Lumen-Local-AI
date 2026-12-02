import type { MessageDto } from "@/types/api";

/**
 * One-tap follow-ups under the newest answer. The label is translated; the phrase sent stays English, because the
 * harness rules (rules/harness.yaml: router.followUpPatterns, the point-back and table patterns, answerInKhmerPatterns)
 * match these English phrases. Code here only picks which chips to show.
 */
export type FollowUpKey = "continue" | "shorter" | "simpler" | "table" | "inKhmer" | "inEnglish" | "more";

export type FollowUp = { key: FollowUpKey; phrase: string };

const PHRASES: Record<FollowUpKey, string> = {
  continue: "continue",
  shorter: "make it shorter",
  simpler: "make it simpler",
  table: "put it in a table",
  inKhmer: "in khmer",
  inEnglish: "in english",
  more: "tell me more",
};

const chip = (key: FollowUpKey): FollowUp => ({ key, phrase: PHRASES[key] });

/**
 * The chips for an answer: none on blocked, abstained or support answers; only "Continue" on a stopped one. "Continue"
 * also when the answer was cut off by its length limit (shown first). One language switch: the language the answer is not in ("In Khmer"
 * only while Khmer translation is ready; none for an answer shown in both languages).
 */
export function followUpsFor(message: MessageDto, options: { translation: boolean }): FollowUp[] {
  const { status, meta } = message;
  // A stopped answer can be finished: the harness writes only the rest (shown joined to it).
  if (status === "STOPPED") return [chip("continue")];
  if (status !== "COMPLETE" || meta.guard?.action === "SUPPORT") return [];
  const out: FollowUp[] = [];
  if (meta.finishReason === "LENGTH") out.push(chip("continue"));
  out.push(chip("shorter"), chip("simpler"), chip("table"));
  if (meta.outputLanguage === "KM") out.push(chip("inEnglish"));
  else if (meta.outputLanguage === "EN" && options.translation) out.push(chip("inKhmer"));
  out.push(chip("more"));
  return out;
}
