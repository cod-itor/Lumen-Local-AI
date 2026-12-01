"use client";

import { useSyncExternalStore } from "react";

const noop = () => () => {};

/** false during the server render and hydration, true afterwards: for values the server cannot know (theme, storage). */
export function useHydrated() {
  return useSyncExternalStore(noop, () => true, () => false);
}
