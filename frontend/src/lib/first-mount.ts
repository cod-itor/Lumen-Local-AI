"use client";

import { useEffect } from "react";

/**
 * Route templates fade each page in on navigation. On the very first page of a visit there is nothing to fade from,
 * and an `initial` style would ship in the server HTML (the page stays invisible until the JavaScript has loaded), so
 * the first mount starts in its final state. Server and first client render agree (both "first"); the flag flips in an
 * effect, which only runs in the browser.
 */
let mounted = false;

export function useIsFirstMount() {
  const first = !mounted;
  useEffect(() => {
    mounted = true;
  }, []);
  return first;
}
