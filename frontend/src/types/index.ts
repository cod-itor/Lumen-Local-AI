/**
 * Shared domain types. Mock data (src/mocks) and services (src/services) both
 * conform to these, so swapping mocks for a real API only touches src/services.
 */

import type { Localized } from "@/i18n/config";
import type { FeatureKey } from "@/lib/status";

export type User = {
  id: string;
  name: string;
  initials: string;
  plan: string; // e.g. "Student · Free"
};

export type ModelState = "ready" | "loading" | "idle" | "unavailable";

export type ModelStatus = {
  name: string; // "Llama 3.2"
  state: ModelState;
  /** Status line under the name, already in the UI language. The state label comes from the dictionary. */
  detail: string;
};

export type AppSection = "chat" | "documents" | "image" | "learn" | "pages";

export type ChatSummary = {
  id: string;
  title: string;
  pinned?: boolean;
  /** Where this history item navigates. Defaults to /chat/[id]. */
  href?: string;
};

export type Suggestion = {
  id: string;
  label: Localized<string>;
  /** A host feature the suggestion only makes sense with (shown disabled, with the reason, when it is off). */
  needs?: FeatureKey;
};
