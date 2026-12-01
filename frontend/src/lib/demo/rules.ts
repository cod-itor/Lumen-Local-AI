import type { RulesDto } from "@/lib/rules";
import { fail } from "./http";
import { DEMO_RULE_GROUPS } from "./rules-catalog";

/**
 * Demo mirror of `GET /api/rules` / `PATCH /api/rules`, serving the catalogue generated from rules/catalog.yaml
 * (./rules-catalog.ts), so the demo shows the same 40 rules as the real app. The account's switches live on the demo
 * user record (`rulesDisabled`), so they persist with the rest of the demo.
 */

export const RULE_IDS = new Set(DEMO_RULE_GROUPS.flatMap((g) => g.rules.map((r) => r.id)));
const LOCKED = new Set(DEMO_RULE_GROUPS.flatMap((g) => g.rules.filter((r) => r.locked).map((r) => r.id)));

type WithRules = { rulesDisabled?: string[] };

/**
 * Demo-only test switches for the panel's other states, set by hand in the browser console:
 * localStorage["lumen-demo-rules"] = "readonly" (server forbids switching) | "aidown" (GET → 503) | "savefail" (PATCH → 500).
 */
function demoFlag(): string {
  try {
    return window.localStorage.getItem("lumen-demo-rules") ?? "";
  } catch {
    return "";
  }
}

export function rulesDto(u: object): RulesDto {
  if (demoFlag() === "aidown") fail(503, "AI_UNAVAILABLE", "The AI service is not running.");
  const disabled = ((u as WithRules).rulesDisabled ?? []).filter((id) => RULE_IDS.has(id) && !LOCKED.has(id));
  const off = new Set(disabled);
  return {
    canSwitch: demoFlag() !== "readonly",
    disabled,
    rulesVersion: "rules-demo",
    groups: DEMO_RULE_GROUPS.map((g) => ({ ...g, rules: g.rules.map((r) => ({ ...r, enabled: !off.has(r.id) })) })),
  };
}

/** PATCH body check, as the backend does: 400 VALIDATION_ERROR for an unknown or locked id. */
export function setDisabled(u: object, body: Record<string, unknown>) {
  if (demoFlag() === "readonly") fail(403, "FORBIDDEN", "Switching rules is turned off on this server.");
  if (demoFlag() === "savefail") fail(500, "INTERNAL_ERROR", "Something went wrong.");
  const list = body.disabled;
  if (!Array.isArray(list) || list.some((x) => typeof x !== "string"))
    fail(400, "VALIDATION_ERROR", "The request is not valid.", { fields: { disabled: "must be a list of rule ids" } });
  const ids = [...new Set(list as string[])];
  const bad = ids.find((id) => !RULE_IDS.has(id) || LOCKED.has(id));
  if (bad) fail(400, "VALIDATION_ERROR", "The request is not valid.", { fields: { disabled: `${bad} can't be switched off` } });
  (u as WithRules).rulesDisabled = ids;
}

/** Spread into a demo answer's meta: `rulesOff` only when something is off (absent otherwise, as in the contract). */
export function rulesOffMeta(u: object): { rulesOff?: string[] } {
  const off = ((u as WithRules).rulesDisabled ?? []).filter((id) => RULE_IDS.has(id) && !LOCKED.has(id));
  return off.length ? { rulesOff: off } : {};
}
