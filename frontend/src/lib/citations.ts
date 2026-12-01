/**
 * General chats do not draw the inline `[n]` citation markers (the sources live in the side card). This removes them
 * for display and copy only; the stored message keeps them. Code (fenced blocks and inline `code`) is left alone, and a
 * marker never eats a following Markdown link (`[1](url)`).
 *
 * "byproduct [1]."  → "byproduct."      "steps [2], [4]." → "steps."      "[1] [3] text" → "text"
 */
const MARKERS = /(?:[ \t]*\[\d+(?:\s*[,–-]\s*\d+)*\](?!\()(?:[ \t]*,(?=[ \t]*\[\d))?)+/g;

function stripLine(line: string): string {
  // Split on inline code spans; only even parts are prose.
  const parts = line.split(/(`+[^`]*`+)/);
  const out = parts.map((p, i) => (i % 2 ? p : p.replace(MARKERS, ""))).join("");
  // A marker at the start of a line (or right after a list/heading prefix) leaves a space behind: drop it.
  if (!/^[ \t]/.test(line)) return out.replace(/^[ \t]+/, "");
  return out.replace(/^([ \t]*(?:[-*+]|\d+[.)]|#{1,6})[ \t])[ \t]+/, "$1");
}

export function stripCitations(md: string): string {
  let fence: string | null = null;
  return md
    .split("\n")
    .map((line) => {
      const f = /^\s*(`{3,}|~{3,})/.exec(line);
      if (f) {
        if (!fence) fence = f[1][0];
        else if (f[1][0] === fence) fence = null;
        return line;
      }
      return fence ? line : stripLine(line);
    })
    .join("\n");
}

/** A page's date is worth showing only when it is a recent publication date (old dates are often creation dates). */
export function recentDate(publishedAt: string | null | undefined, now = Date.now()): string | null {
  if (!publishedAt) return null;
  const t = Date.parse(publishedAt);
  if (Number.isNaN(t) || t > now + 86_400_000) return null;
  const twoYears = 730 * 86_400_000;
  return now - t <= twoYears ? publishedAt.slice(0, 10) : null;
}

/**
 * Sources the answer actually cites: a source counts when its number appears in `grounding.sentences[].citations`.
 * No grounding data (an abstain, an old message) → none. Used by the Documents chips and the general chat's card.
 */
export function citedSources<T extends { n: number }>(
  sources: T[],
  grounding: { sentences: { citations: number[] }[] } | null | undefined,
): T[] {
  if (!grounding) return [];
  const cited = new Set(grounding.sentences.flatMap((s) => s.citations));
  return sources.filter((s) => cited.has(s.n));
}

const CITE_RUN = String.raw`(?:\[\d+(?:\s*,\s*\d+)*\](?!\())+`;

function tidyLine(line: string): string {
  // A marker opening a line ("[1] android/app/build.gradle.kts") belongs after that line's content.
  const lead = new RegExp(String.raw`^([ \t]*(?:(?:[-*+]|\d+[.)]|#{1,6}|>)[ \t]+)?)((?:\[\d+(?:\s*,\s*\d+)*\][ \t]*)+)(\S.*)$`).exec(line);
  let s = lead ? `${lead[1]}${lead[3].replace(/[ \t]+$/, "")}${lead[2].replace(/[ \t]+/g, "")}` : line;
  const parts = s.split(/(`+[^`]*`+)/);
  s = parts
    .map((p, i) => {
      if (i % 2) return p;
      return (
        p
          // "word [1]" → "word[1]": the marker is glued to what it cites.
          .replace(new RegExp(String.raw`[ \t]+(${CITE_RUN})`, "g"), "$1")
          // "Play.[1]" → "Play[1].": the marker always sits before the final punctuation.
          .replace(new RegExp(String.raw`([.!?។;:,]+)(${CITE_RUN})(?=\s|$)`, "g"), "$2$1")
      );
    })
    .join("");
  // A marker right after inline code ("`x.kts` [1]") is glued too.
  return s.replace(new RegExp(String.raw`(\`)[ \t]+(${CITE_RUN})`, "g"), "$1$2");
}

/** Documents answers: places `[n]` markers consistently (display only; code is left alone). */
export function tidyCitations(md: string): string {
  let fence: string | null = null;
  return md
    .split("\n")
    .map((line) => {
      const f = /^\s*(`{3,}|~{3,})/.exec(line);
      if (f) {
        if (!fence) fence = f[1][0];
        else if (f[1][0] === fence) fence = null;
        return line;
      }
      return fence ? line : tidyLine(line);
    })
    .join("\n");
}
