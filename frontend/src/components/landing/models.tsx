import Link from "next/link";
import { Icon } from "@/components/icon";
import type { LandingContent } from "@/types/landing";
import { SpotlightCard } from "./effects";
import { LiftCard, Reveal } from "./motion";
import { Container, Eyebrow, GlassChip, SectionTitle } from "./primitives";

/** "Bring your own model": the three places a model can run, then Model Test. */
export function Models({ models }: { models: LandingContent["models"] }) {
  const t = models.test;
  return (
    <section id="models" className="scroll-mt-24 px-4 pt-24 sm:px-8 lg:pt-[140px] xl:px-0">
      <Container className="flex flex-col items-center gap-[18px]">
        <Reveal className="flex flex-col items-center gap-[18px]">
          <Eyebrow>{models.eyebrow}</Eyebrow>
          <SectionTitle>{models.title}</SectionTitle>
          <p className="max-w-[660px] text-center text-[16px] leading-[25px] text-muted-foreground sm:text-[18px] sm:leading-[27px]">
            {models.subtitle}
          </p>
        </Reveal>

        <div className="grid w-full grid-cols-1 gap-5 pt-[30px] md:grid-cols-3">
          {models.items.map((m, i) => (
            <Reveal key={m.id} delay={i * 0.06} className="h-full">
                <SpotlightCard className="h-full rounded-2xl">
                  <LiftCard className="glass flex h-full flex-col items-start gap-3 rounded-2xl p-[26px]">
                    <span className="bg-tint-gradient flex size-[46px] items-center justify-center rounded-lg border-[1.5px] border-border-glass text-foreground">
                      <Icon name={m.icon} size={20} />
                    </span>
                    <h3 className="pt-1 text-[20px] leading-[normal] font-semibold tracking-[-0.2px] text-foreground">{m.title}</h3>
                    <p className="flex-1 text-[15px] leading-[22px] text-muted-foreground">{m.description}</p>
                    <GlassChip className="px-3 py-[5px] font-mono text-[11.5px] leading-[normal] font-medium">{m.chip}</GlassChip>
                  </LiftCard>
                </SpotlightCard>
            </Reveal>
          ))}
        </div>

        <Reveal className="w-full">
          <div className="glass flex w-full flex-col items-start gap-4 rounded-2xl p-[26px] sm:flex-row sm:items-center sm:gap-6">
            <span className="bg-primary-fill flex size-[46px] shrink-0 items-center justify-center rounded-lg">
              <Icon name="landing-check" size={20} />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <h3 className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[20px] leading-[normal] font-semibold tracking-[-0.2px] text-foreground">
                {t.title}
                <GlassChip className="px-3 py-[5px] text-[11.5px] leading-[normal] font-medium tracking-normal">{t.chip}</GlassChip>
              </h3>
              <p className="text-[15px] leading-[22px] text-muted-foreground">{t.description}</p>
            </div>
            <Link
              href={t.link.href}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-5 py-3 text-[14.5px] leading-[normal] font-medium text-foreground inset-ring-[1.2px] inset-ring-foreground/20 transition-colors hover:bg-accent"
            >
              {t.link.label}
              <Icon name="landing-arrow" size={15} />
            </Link>
          </div>
        </Reveal>
      </Container>
    </section>
  );
}
