/**
 * Older web answers saved a search engine's redirect instead of the page address
 * (`https://search.brave.com/go/v1/<token>`, or host-less `http:///go/v1/…`). Its target cannot be decoded, and
 * opening it shows the engine's "Check this link before continuing" page, so such a source is never a link: the title
 * is shown as plain text, and exports and reference lists leave the address out. It still counts as a source.
 */
export function isEngineRedirect(url: string | null | undefined): boolean {
  if (!url) return false;
  // Checked before URL parsing: "http:///go/v1/x" parses with "go" as the host.
  if (/^https?:\/{3}go\/v\d+\//i.test(url)) return true;
  try {
    const u = new URL(url);
    return /(^|\.)search\.brave\.com$/i.test(u.hostname) && /^\/go\//i.test(u.pathname);
  } catch {
    return false;
  }
}

/** The address a source may link to: http(s) only and never an engine redirect; null otherwise. */
export function sourceHref(url: string | null | undefined): string | null {
  if (!url || !/^https?:\/\//i.test(url) || isEngineRedirect(url)) return null;
  return url;
}
