/**
 * Settings → AI & models. Lumen does not host AI: every model runs on the
 * user's own computer (via Ollama). These types describe the explainer, setup steps and the rules Lumen wraps
 * around the models.
 * The service returns this content as Localized<AiSettingsContent> (every
 * language); technical tokens (model names, tags, commands) stay as-is.
 */

export type GuardrailGroup = {
  id: string;
  title: string;
  appliesTo: string;
  icon: string;
  rules: { title: string; detail: string }[];
};

export type PrivacyRow = { feature: string; runsOn: string; leaves: string; level: "none" | "some" | "planned" };

export type AiSettingsContent = {
  runtime: { name: string; host: string; version: string; connected: boolean };
  explainer: { title: string; body: string; points: { title: string; detail: string }[] };
  setup: { title: string; detail: string; command?: string }[];
  guardrails: GuardrailGroup[];
  guardrailNote: string;
  privacy: PrivacyRow[];
};
