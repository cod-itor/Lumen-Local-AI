"use client";

import Link from "next/link";
import { ArrowRight, Info, Laptop, Sparkles } from "lucide-react";
import { type ReactNode } from "react";
import { LanguageSwitcher } from "@/i18n/language-switcher";
import { format } from "@/i18n/messages";
import { useLocalized, useMessages } from "@/i18n/provider";
import { showSettingsSection, type SettingsSection } from "@/lib/settings-modal";
import { mockAiSettings } from "@/mocks/settings";
import { cn } from "@/lib/utils";
import type { PrivacyRow } from "@/types/settings";
import { AppearanceSettings } from "./appearance";
import { CopyCommand } from "./copy-command";
import { SettingsIcon } from "./icons";
import { AccountCard, AnswerLanguage, YourModels } from "./live-settings";
import { YourData } from "./your-data";
import { CustomInstructions } from "./custom-instructions";
import { AskBeforeSearch } from "./ask-before-search";
import { RulesSettingsEntry } from "@/components/rules/rules-settings-entry";
import { ModelsManager } from "./models-manager";

/**
 * The Settings dialog's section list (owner: Settings is a modal over the app, not a page). The nav, its order and each
 * section's content live here; `settings-modal.tsx` draws the dialog. "manage-models" is the Models → Manage view.
 */
export const SETTINGS_NAV = [
  { id: "account", key: "account" },
  { id: "models", key: "models" },
  { id: "language", key: "language" },
  { id: "personalize", key: "personalize" },
  { id: "appearance", key: "appearance" },
  { id: "privacy", key: "privacy" },
  { id: "about", key: "about" },
] as const satisfies readonly { id: SettingsSection; key: string }[];

/** The nav item a view belongs to (Manage models is part of Models). */
export const navOf = (section: SettingsSection): SettingsSection => (section === "manage-models" ? "models" : section);

const LEAVES: Record<PrivacyRow["level"], string> = {
  none: "bg-success/15 text-success-foreground",
  some: "bg-brand-orange-soft text-foreground",
  planned: "bg-foreground/8 text-muted-foreground",
};

/** One section of Settings, with its current content and behaviour. */
export function SettingsSectionBody({ section }: { section: SettingsSection }) {
  const ai = useLocalized(mockAiSettings);
  const m = useMessages();
  const s = m.settings;

  switch (section) {
    case "account":
      return (
        <Section id="account" title={s.account.title}>
          <AccountCard />
          <YourData />
        </Section>
      );
    case "models":
      return (
        <Section id="models" title={s.yourModels.title} description={s.yourModels.description}>
          <YourModels />
        </Section>
      );
    case "manage-models":
      return <ModelsManager onBack={() => showSettingsSection("models")} />;
    case "language":
      return (
        <Section id="language" title={s.language.title}>
          <div className="glass flex flex-wrap items-center gap-4 rounded-3xl p-5">
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-[15px] font-semibold text-foreground">{s.language.label}</span>
              <span className="text-[13.5px] text-muted-foreground">{m.common.languageHint}</span>
            </div>
            <LanguageSwitcher />
          </div>
          <AnswerLanguage />
        </Section>
      );
    case "personalize":
      return (
        <Section id="personalize" title={s.personalize.title} description={s.personalize.description}>
          <CustomInstructions />
        </Section>
      );
    case "appearance":
      return (
        <Section id="appearance" title={s.appearance.title}>
          <AppearanceSettings />
        </Section>
      );
    case "privacy":
      return (
        <Section id="privacy" title={s.nav.privacy}>
          <AskBeforeSearch />
          <RulesSettingsEntry />
        </Section>
      );
    case "about":
      return (
        <Section id="about" title={s.about.title} description={s.about.description}>
          <div className="flex flex-col gap-12">
              <Section sub id="how-it-works" title={ai.explainer.title} description={ai.explainer.body}>
                <div className="grid gap-3 md:grid-cols-[1fr_auto_1fr_auto_1fr] md:items-stretch">
                  {ai.explainer.points.map((p, i) => (
                    <ExplainerStep key={i} index={i} title={p.title} detail={p.detail} last={i === ai.explainer.points.length - 1} />
                  ))}
                </div>
              </Section>

              <Section sub id="setup" title={s.setup.title} description={s.setup.description}>
                <div className="glass flex flex-col gap-1 rounded-3xl p-3 sm:p-4">
                  <ol className="flex flex-col">
                    {ai.setup.map((step, i) => (
                      <li key={i} className="relative flex gap-4 p-3">
                        {i < ai.setup.length - 1 && <span aria-hidden className="absolute top-12 bottom-0 left-[27px] w-px bg-border" />}
                        <span className="bg-primary-fill relative z-10 flex size-8 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold">
                          {i + 1}
                        </span>
                        <div className="flex min-w-0 flex-1 flex-col gap-2 pt-1">
                          <div>
                            <div className="text-[15px] font-semibold text-foreground">{step.title}</div>
                            <div className="text-[14px] text-muted-foreground">{step.detail}</div>
                          </div>
                          {step.command && <CopyCommand value={step.command} />}
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>
              </Section>

              <Section sub id="guardrails" title={s.guardrails.title} description={s.guardrails.description}>
                <div className="grid gap-4 md:grid-cols-2">
                  {ai.guardrails.map((g, i) => (
                    <div key={g.id} className={cn("glass flex flex-col gap-4 rounded-3xl p-5", i === 0 && "md:col-span-2")}>
                      <div className="flex items-center gap-3">
                        <span className="flex size-10 items-center justify-center rounded-2xl bg-foreground/8 text-foreground">
                          <SettingsIcon name={g.icon} className="size-5" />
                        </span>
                        <div className="flex flex-col">
                          <span className="text-[16px] font-semibold text-foreground">{g.title}</span>
                          <span className="text-[12.5px] text-muted-foreground">{format(s.guardrails.appliesTo, { target: g.appliesTo })}</span>
                        </div>
                      </div>
                      <ul className={cn("grid gap-3", i === 0 && "sm:grid-cols-2")}>
                        {g.rules.map((r, j) => (
                          <li key={j} className="flex flex-col gap-0.5 rounded-2xl bg-foreground/5 p-3.5">
                            <span className="text-[14.5px] font-medium text-foreground">{r.title}</span>
                            <span className="text-[13.5px] leading-[20px] text-muted-foreground">{r.detail}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
                <div className="flex items-start gap-3 rounded-2xl border border-brand-orange-line/60 bg-brand-orange-soft p-4">
                  <Info className="mt-0.5 size-4.5 shrink-0 text-brand-orange-strong dark:text-brand-orange" />
                  <p className="text-[14px] leading-[21px] text-foreground">{ai.guardrailNote}</p>
                </div>
              </Section>

              <Section sub id="data" title={s.privacy.title} description={s.privacy.description}>
                <div className="glass overflow-hidden rounded-3xl">
                  <table className="w-full text-left text-[14px]">
                    <thead className="hidden bg-foreground/5 text-[12px] tracking-wide text-muted-foreground uppercase sm:table-header-group">
                      <tr>
                        <th scope="col" className="px-5 py-3 font-semibold">{s.privacy.feature}</th>
                        <th scope="col" className="px-5 py-3 font-semibold">{s.privacy.runsOn}</th>
                        <th scope="col" className="px-5 py-3 font-semibold">{s.privacy.leaves}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {ai.privacy.map((p, i) => (
                        <tr key={i} className="flex flex-col gap-1.5 px-5 py-4 sm:table-row sm:p-0">
                          <th scope="row" className="font-semibold text-foreground sm:px-5 sm:py-4">{p.feature}</th>
                          <td className="text-muted-foreground sm:px-5 sm:py-4">
                            <span className="inline-flex items-center gap-1.5">
                              <Laptop className="size-3.5" /> {p.runsOn}
                            </span>
                          </td>
                          <td className="sm:px-5 sm:py-4">
                            <span className={cn("inline-block rounded-xl px-2.5 py-1 text-[13px] font-medium", LEAVES[p.level])}>{p.leaves}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Link href="/coming-soon" className="glass group flex items-center gap-3 rounded-2xl p-4 transition-transform hover:-translate-y-0.5">
                  <Sparkles className="size-4.5 text-brand-orange-strong dark:text-brand-orange" />
                  <span className="flex-1 text-[14px] text-foreground">
                    {s.privacy.comingSoon} <span className="font-medium">{s.privacy.comingSoonProduct}</span>
                  </span>
                  <ArrowRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                </Link>
              </Section>
          </div>
        </Section>
      );
  }
}

function Section({
  id,
  title,
  description,
  sub = false,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  /** A part inside a section (How Lumen works): a smaller heading one level down. */
  sub?: boolean;
  children: ReactNode;
}) {
  const H = sub ? "h4" : "h3";
  return (
    <section id={`settings-${id}`} aria-labelledby={`settings-${id}-title`} className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <H
          id={`settings-${id}-title`}
          className={
            sub
              ? "text-[19px] leading-[26px] font-semibold tracking-[-0.3px] text-foreground"
              : "text-[24px] leading-[30px] font-semibold tracking-[-0.5px] text-foreground sm:text-[26px]"
          }
        >
          {title}
        </H>
        {description && <p className="max-w-[680px] text-[15.5px] leading-[24px] text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}

function ExplainerStep({ index, title, detail, last }: { index: number; title: string; detail: string; last: boolean }) {
  return (
    <>
      <div className="glass flex flex-col gap-2 rounded-2xl p-4">
        <span className="flex items-center gap-2 text-[15px] font-semibold text-foreground">
          <span className="flex size-7 items-center justify-center rounded-full bg-foreground/8 text-[12px]">{index + 1}</span>
          {title}
        </span>
        <span className="text-[14px] leading-[20px] text-muted-foreground">{detail}</span>
      </div>
      {!last && <ArrowRight aria-hidden className="mx-auto size-4 rotate-90 self-center text-muted-foreground md:rotate-0" />}
    </>
  );
}
