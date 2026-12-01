import type { ClientGuardConfig, LoopConfig } from "@/types/api";

/** Advisory output checks while a browser-side model writes (FRONTEND.md §5); the server repeats all of them. */
export function createClientGuard(cfg: ClientGuardConfig) {
  const patterns = cfg.stopPatterns.flatMap((p) => {
    try {
      return [new RegExp(p, "iu")];
    } catch {
      return [];
    }
  });
  let lastCheckLen = 0;
  return {
    check(text: string): null | { reason: "GUARD_STOP" | "LOOP_STOP" | "LENGTH" } {
      if (text.length > cfg.maxOutputChars) return { reason: "LENGTH" };
      if (text.length - lastCheckLen < cfg.loop.checkEveryChars) return null;
      lastCheckLen = text.length;
      if (patterns.some((r) => r.test(text))) return { reason: "GUARD_STOP" };
      if (hasLoop(text, cfg.loop)) return { reason: "LOOP_STOP" };
      return null;
    },
  };
}

/** Same algorithm as HARNESS.md §8.4; every number comes from rules/harness.yaml → loopDetection. */
export function hasLoop(text: string, cfg: LoopConfig): boolean {
  const w = text.slice(-cfg.windowChars);
  for (let L = cfg.minRepeatLen; L <= cfg.maxRepeatLen; L += cfg.repeatLenStep) {
    const tail = w.slice(-L);
    if (tail.length < L) break;
    let count = 0;
    let from = 0;
    let idx: number;
    while ((idx = w.indexOf(tail, from)) !== -1) {
      count++;
      from = idx + L;
    }
    if (count >= cfg.maxRepeats) return true;
  }
  const lines = w.split("\n").map((l) => l.trim()).filter((l) => l.length >= cfg.sameLineMinChars);
  let run = 1;
  for (let i = 1; i < lines.length; i++) {
    run = lines[i] === lines[i - 1] ? run + 1 : 1;
    if (run >= cfg.sameLineRepeats) return true;
  }
  return false;
}

/** Reasoning blocks of the model families people run locally (same list as the AI service, HARNESS.md §8.1). */
const REASONING_PAIRS: [string, string][] = [
  ["<think>", "</think>"],
  ["<|channel>thought", "<channel|>"],
  ["<thinking>", "</thinking>"],
  ["<reasoning>", "</reasoning>"],
  ["<thought>", "</thought>"],
  ["[THINK]", "[/THINK]"],
  ["<|begin_of_thought|>", "<|end_of_thought|>"],
];

/** Special tokens, never written in normal prose: they count wherever they stand (outside code). */
const SPECIAL_OPENERS = new Set(["<|channel>thought", "<|begin_of_thought|>"]);
const SPECIAL_CLOSERS = new Set(["<channel|>", "<|end_of_thought|>"]);
const CLOSER_OF = new Map(REASONING_PAIRS);
const OPENERS = new RegExp(REASONING_PAIRS.map(([s]) => s.replace(/[|[\]]/g, "\\$&")).join("|"), "g");
/** What must follow an orphan word-style closing tag: optional spaces/tabs, then a line break or the end. */
const AFTER_CLOSE = /[ \t]*(?:\r?\n|(?![\s\S]))/y;
/** Tags some models put around the answer itself: the tags go, the answer stays (only as a pair around everything). */
const WRAP_TAG = /<(\/?)(answer|final_answer|final|response|output|solution)>|<\|(begin|end)_of_solution\|>/giu;
/** Python's `\s` (str.isspace); JavaScript's `\s` differs on a few control and BOM characters. */
const WS = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const IS_WS = new RegExp(`[${WS}]`, "u");
const LABEL = new RegExp(`^[${WS}]*(?:Assistant|ANSWER|Answer)[${WS}]*:[${WS}]*`, "u");
const LEADING_WS = new RegExp(`^[${WS}]+`, "u");
const MAX_PASSES = 16;
/**
 * Code that CommonMark renders as code: a fenced block whose opening line starts with at most 3 spaces and ``` or ~~~
 * (closed by the same fence, or running to the end of the text) and an inline span closed by a backtick run of the
 * same length on the same line. Same pattern as the AI service (`markdown_policy._FENCE`), written for JavaScript
 * with Python's meaning kept: DOTALL `.` is `[\s\S]`, the MULTILINE `^` / `$` (line starts and ends at `\n` only;
 * JavaScript's `m` flag would also break lines at `\r`) are `(?<![^\n])` / `(?=\n|(?![\s\S]))`, and `u` counts
 * characters as Python does. Indented code blocks and fences in blockquotes are not code here (as on the server).
 */
const CODE =
  /((?<![^\n]) {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:(?<![^\n]) {0,3}\2[`~]*[ \t]*(?=\n|(?![\s\S]))|(?![\s\S]))|(?<!`)(`+)(?!`)[^\n]{1,2000}?(?<!`)\3(?!`))/gu;

/** Is a position inside code? Binary search over the code ranges of one text. */
function codeChecker(text: string): (pos: number) => boolean {
  const ranges: [number, number][] = [];
  for (const m of text.matchAll(CODE)) ranges.push([m.index, m.index + m[0].length]);
  return (pos) => {
    let lo = 0;
    let hi = ranges.length - 1;
    let k = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ranges[mid][0] <= pos) {
        k = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return k >= 0 && pos < ranges[k][1];
  };
}

/**
 * After keeping text[from, to) behind text that was (or was not) at a line start: is it at a line start now? A line
 * start is the start of the text, or a line break followed only by spaces/tabs.
 */
function lineStartAfter(atStart: boolean, text: string, from: number, to: number): boolean {
  if (from >= to) return atStart;
  const nl = text.lastIndexOf("\n", to - 1);
  const tail = nl >= from ? nl + 1 : from;
  for (let i = tail; i < to; i++) if (text[i] !== " " && text[i] !== "\t") return false;
  return nl >= from ? true : atStart;
}

/**
 * Rule 1, all pairs in one left-to-right scan. A special-token opener counts anywhere outside code; a word-style one
 * only at a line start of the kept text (a block right after a removed block counts too). With no closing tag the
 * rest of the text is hidden.
 */
function removeBlocks(text: string): string {
  OPENERS.lastIndex = 0;
  let m = OPENERS.exec(text);
  if (!m) return text;
  const inCode = codeChecker(text);
  let out = "";
  let pos = 0; // text[pos:] not yet decided
  let seen = 0;
  let atStart = true; // the kept text up to `seen` is at a line start (or not)
  while (m) {
    const i = m.index;
    const opener = m[0];
    atStart = lineStartAfter(atStart, text, seen, i);
    seen = i;
    if (inCode(i) || (!SPECIAL_OPENERS.has(opener) && !atStart)) {
      OPENERS.lastIndex = i + 1; // shown as code, or a tag mentioned in a sentence: not reasoning
      m = OPENERS.exec(text);
      continue;
    }
    out += text.slice(pos, i);
    const closer = CLOSER_OF.get(opener) ?? opener;
    const j = text.indexOf(closer, i + opener.length);
    if (j === -1) return out; // cut-off (or still streaming) reasoning: nothing after it is the answer
    pos = seen = j + closer.length; // the removed block does not change the kept text's line state
    OPENERS.lastIndex = pos;
    m = OPENERS.exec(text);
  }
  return out + text.slice(pos);
}

/** Rule 2 for one closing tag without an opening tag: drop everything before the last one that counts. */
function dropBeforeOrphan(text: string, end: string): string {
  if (!text.includes(end)) return text;
  const inCode = codeChecker(text);
  const special = SPECIAL_CLOSERS.has(end);
  let cut = -1;
  for (let j = text.indexOf(end); j !== -1; j = text.indexOf(end, j + end.length)) {
    if (inCode(j)) continue;
    const k = j + end.length;
    AFTER_CLOSE.lastIndex = k;
    if (special || AFTER_CLOSE.test(text)) cut = k;
  }
  return cut === -1 ? text : text.slice(cut);
}

/** End of the blank lines and at most 3 spaces of indentation from `a` (not past `b`). */
function leadEnd(text: string, a: number, b: number): number {
  let p = a;
  for (;;) {
    let q = p;
    while (q < b && (text[q] === " " || text[q] === "\t")) q++;
    if (q < b && text[q] === "\n") q++;
    else if (q + 1 < b && text[q] === "\r" && text[q + 1] === "\n") q += 2;
    else break;
    p = q;
  }
  for (let s = 0; s < 3 && p < b && text[p] === " "; s++) p++;
  return p;
}

/**
 * Rule 3: wrapper tags outside code pair like brackets, per tag name; the wrapper goes only when its opening tag is
 * the first thing and the closing tag it pairs with the last thing. Repeated inward with two offsets (linear).
 */
function unwrap(text: string): string {
  const inCode = codeChecker(text);
  const stacks = new Map<string, RegExpMatchArray[]>();
  const pairs = new Map<number, { openEnd: number; closeStart: number; closeEnd: number }>();
  for (const m of text.matchAll(WRAP_TAG)) {
    const at = m.index ?? 0;
    if (inCode(at)) continue;
    const name = m[2] ? m[2].toLowerCase() : "|solution|";
    const closing = m[2] ? m[1] === "/" : m[3] === "end";
    let stack = stacks.get(name);
    if (!stack) stacks.set(name, (stack = []));
    if (!closing) stack.push(m);
    else {
      const open = stack.pop(); // a closing tag with no opening tag pairs with nothing
      if (open) {
        const o = open.index ?? 0;
        pairs.set(o, { openEnd: o + open[0].length, closeStart: at, closeEnd: at + m[0].length });
      }
    }
  }
  let a = 0;
  let b = text.length;
  for (;;) {
    const p = pairs.get(leadEnd(text, a, b));
    if (!p || p.closeEnd > b) return text.slice(a, b);
    for (let i = p.closeEnd; i < b; i++) if (!IS_WS.test(text[i])) return text.slice(a, b);
    a = p.openEnd;
    b = p.closeStart;
  }
}

function stripOnce(text: string): string {
  let out = removeBlocks(text);
  for (const [, end] of REASONING_PAIRS) out = dropBeforeOrphan(out, end);
  if (out.includes("<")) out = unwrap(out);
  return out.replace(LABEL, "");
}

/**
 * Display-time copy of the AI service's reasoning removal (ai-service/app/harness/reasoning.py, HARNESS.md §8.1);
 * the server strips the raw text again at finalize, so this one never hides answer text to catch every leak.
 * "Code" = a fenced block or an inline code span (see CODE).
 * 1. A reasoning pair is removed when its opening tag is outside code and counts (special tokens anywhere, word-style
 *    tags at a line start of the kept text); with no closing tag the rest is hidden.
 * 2. An orphan closing tag drops everything before the last one that counts: a special token anywhere outside code,
 *    a word-style closer only outside code and at the end of a line.
 * 3. Answer wrappers go only as a bracket-matched pair around the whole text (blank lines and up to 3 spaces before).
 * 4. A leading "Answer:" / "Assistant:" label goes.
 * 5. 1–4 repeat until nothing changes (at most 16 passes). Then leading whitespace is trimmed (display only).
 */
export function stripReasoning(text: string): string {
  let out = text;
  for (let n = 0; n < MAX_PASSES; n++) {
    const next = stripOnce(out);
    if (next === out) break;
    out = next;
  }
  return out.replace(LEADING_WS, "");
}
