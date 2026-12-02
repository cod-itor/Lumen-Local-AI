/**
 * Reading comfort constants and the <head> boot script. No React import: the root layout (a server component) imports
 * this file; the hook lives in lib/reading-comfort.ts.
 */
export const ANSWER_SIZES = ["S", "M", "L", "XL"] as const;
export const ANSWER_MEASURES = ["FULL", "COMFORT", "NARROW"] as const;
export type AnswerSize = (typeof ANSWER_SIZES)[number];
export type AnswerMeasure = (typeof ANSWER_MEASURES)[number];

export const READING_KEY = "lumen:reading";
export const ZOOM: Record<AnswerSize, string> = { S: "0.9", M: "1", L: "1.12", XL: "1.25" };
export const MEASURE: Record<AnswerMeasure, string> = { FULL: "none", COMFORT: "72ch", NARROW: "60ch" };

/**
 * Inline, constant script for <head>: applies the saved choice before first paint (no jump after hydration). Contains
 * no user input; unknown values are ignored.
 */
export const readingBootScript = `try{var r=JSON.parse(localStorage.getItem("${READING_KEY}")||"null")||{};var z=${JSON.stringify(ZOOM)}[r.size],m=${JSON.stringify(MEASURE)}[r.measure],s=document.documentElement.style;if(z)s.setProperty("--answer-zoom",z);if(m)s.setProperty("--answer-measure",m)}catch(e){}`;
