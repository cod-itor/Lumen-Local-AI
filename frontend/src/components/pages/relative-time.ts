import type { Locale } from "@/i18n/config";

/** "3 minutes ago", "yesterday", in the app language (Intl, no package). */
export function relativeTime(iso: string, locale: Locale, nowMs = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const rtf = new Intl.RelativeTimeFormat(locale === "km" ? "km" : "en", { numeric: "auto" });
  const s = Math.round((then - nowMs) / 1000);
  const abs = Math.abs(s);
  if (abs < 45) return rtf.format(0, "second");
  if (abs < 45 * 60) return rtf.format(Math.round(s / 60), "minute");
  if (abs < 22 * 3600) return rtf.format(Math.round(s / 3600), "hour");
  if (abs < 6 * 86400) return rtf.format(Math.round(s / 86400), "day");
  if (abs < 28 * 86400) return rtf.format(Math.round(s / (7 * 86400)), "week");
  return new Intl.DateTimeFormat(locale === "km" ? "km-KH" : "en", { dateStyle: "medium" }).format(then);
}
