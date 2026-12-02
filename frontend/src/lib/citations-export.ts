import type { SourceDto } from "@/types/api";
import { sourceHref } from "@/lib/source-url";

/**
 * Reference lines for a web or document source in APA 7, MLA 9 and BibTeX. Pure functions. Sources carry no author,
 * so the title leads (APA, MLA) and the site name is the publisher; the person must check them before handing in.
 * Reference styles are written in English whatever the app language.
 */
export type ReferenceStyle = "APA" | "MLA" | "BIBTEX";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MLA_MONTHS = ["Jan.", "Feb.", "Mar.", "Apr.", "May", "June", "July", "Aug.", "Sept.", "Oct.", "Nov.", "Dec."];

type Ymd = { y: number; m: number; d: number | null };

/** "2026-10-14", "2026-10-14T…" or "2026-10" → parts; anything else → null (then the text is used as given). */
function ymd(value: string | null | undefined): Ymd | null {
  if (!value) return null;
  const r = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(value.trim());
  if (!r) return null;
  const m = Number(r[2]);
  if (m < 1 || m > 12) return null;
  return { y: Number(r[1]), m, d: r[3] ? Number(r[3]) : null };
}

const site = (s: SourceDto) => (s.siteName || hostOf(s.url) || "").replace(/^www\./, "").trim();
const title = (s: SourceDto) => (s.title || site(s) || "Untitled").trim().replace(/\s+/g, " ");

function hostOf(url?: string) {
  try {
    return url ? new URL(url).hostname : "";
  } catch {
    return "";
  }
}

/** Ends a title with a period unless it already ends with punctuation. */
const stop = (t: string) => (/[.!?]$/.test(t) ? t : `${t}.`);

function apa(s: SourceDto, accessed: Date): string {
  const p = ymd(s.publishedAt);
  const date = p ? `${p.y}${p.d ? `, ${MONTHS[p.m - 1]} ${p.d}` : `, ${MONTHS[p.m - 1]}`}` : s.publishedAt?.trim() || "n.d.";
  const parts = [`${stop(title(s))} (${date}).`];
  if (site(s)) parts.push(`${stop(site(s))}`);
  if (s.kind === "DOC" && s.page) parts.push(`p. ${s.page}.`);
  if (s.url) {
    const a = `${MONTHS[accessed.getMonth()]} ${accessed.getDate()}, ${accessed.getFullYear()}`;
    parts.push(p ? s.url : `Retrieved ${a}, from ${s.url}`);
  }
  return parts.join(" ");
}

function mla(s: SourceDto, accessed: Date): string {
  const p = ymd(s.publishedAt);
  const date = p ? `${p.d ? `${p.d} ` : ""}${MLA_MONTHS[p.m - 1]} ${p.y}` : s.publishedAt?.trim() || "";
  const t = title(s);
  const quoted = /[.!?]$/.test(t) ? `“${t}”` : `“${t}.”`;
  const tail = [site(s), date, s.kind === "DOC" && s.page ? `p. ${s.page}` : "", s.url ?? ""].filter(Boolean).join(", ");
  const accessedText = s.url ? ` Accessed ${accessed.getDate()} ${MLA_MONTHS[accessed.getMonth()]} ${accessed.getFullYear()}.` : "";
  return `${quoted}${tail ? ` ${tail}.` : ""}${accessedText}`;
}

const bibEscape = (t: string) => t.replace(/[\\{}]/g, "").replace(/([&%$#_])/g, "\\$1").replace(/[~^]/g, "");

function bibtex(s: SourceDto, accessed: Date): string {
  const p = ymd(s.publishedAt);
  const key = `${(site(s) || "source").replace(/[^A-Za-z0-9]+/g, "").toLowerCase().slice(0, 20) || "source"}${p?.y ?? "nd"}${s.n}`;
  const fields: [string, string][] = [["title", `{${bibEscape(title(s))}}`]];
  if (site(s)) fields.push(["publisher", `{${bibEscape(site(s))}}`]);
  fields.push(["year", `{${p ? p.y : bibEscape(s.publishedAt?.trim() || "n.d.")}}`]);
  if (p) fields.push(["month", `{${MONTHS[p.m - 1].slice(0, 3).toLowerCase()}}`]);
  if (s.url) fields.push(["url", `{${s.url.replace(/[{}\\]/g, "")}}`]);
  const iso = `${accessed.getFullYear()}-${String(accessed.getMonth() + 1).padStart(2, "0")}-${String(accessed.getDate()).padStart(2, "0")}`;
  fields.push(["note", `{Accessed ${iso}}`]);
  return `@misc{${key},\n${fields.map(([k, v]) => `  ${k} = ${v}`).join(",\n")}\n}`;
}

/** One reference per source, in the given style; `accessed` is the date of the answer that used them. */
export function formatReferences(sources: SourceDto[], style: ReferenceStyle, accessed: string | Date): string {
  const at = typeof accessed === "string" ? new Date(accessed) : accessed;
  const when = Number.isNaN(at.getTime()) ? new Date() : at;
  const one = style === "APA" ? apa : style === "MLA" ? mla : bibtex;
  // An engine redirect or non-web address is left out: the reference keeps the title only (lib/source-url).
  const lines = sources.map((s) => one({ ...s, url: sourceHref(s.url) ?? undefined }, when));
  // APA and MLA reference lists are alphabetical; BibTeX keeps the answer's order.
  if (style !== "BIBTEX") lines.sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
  return lines.join(style === "BIBTEX" ? "\n\n" : "\n");
}
