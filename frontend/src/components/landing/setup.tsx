import { Icon } from "@/components/icon";
import type { LandingContent } from "@/types/landing";
import { ChevronRight } from "lucide-react";
import { InstallCard } from "./install";
import { Reveal } from "./motion";
import { Container, Eyebrow, SectionTitle } from "./primitives";

/** Setup band: the one-line installer and `lumen`, then the README's commands word for word in a "by hand" fold. */
export function Setup({ setup }: { setup: LandingContent["setup"] }) {
  return (
    <section id="setup" className="scroll-mt-24 px-4 pt-24 sm:px-8 lg:pt-[140px] xl:px-0">
      <Container className="flex flex-col items-center gap-[18px]">
        <Reveal className="flex flex-col items-center gap-[18px]">
          <Eyebrow>{setup.eyebrow}</Eyebrow>
          <SectionTitle>{setup.title}</SectionTitle>
          <p className="max-w-[660px] text-center text-[16px] leading-[25px] text-muted-foreground sm:text-[18px] sm:leading-[27px]">
            {setup.subtitle}
          </p>
        </Reveal>

        <Reveal className="w-full max-w-[920px] pt-[30px]">
          <InstallCard install={setup.install} />
          <details className="group mt-4">
            <summary className="mx-auto flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-lg px-2 py-1.5 text-[14px] font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
              <ChevronRight size={15} aria-hidden className="transition-transform group-open:rotate-90 motion-reduce:transition-none" />
              {setup.install.byHand}
            </summary>
          <div className="glass mt-3 overflow-hidden rounded-2xl">
            <div aria-hidden className="flex items-center gap-1.5 border-b border-foreground/8 px-4 py-3">
              <span className="size-2.5 rounded-full bg-foreground/15" />
              <span className="size-2.5 rounded-full bg-foreground/15" />
              <span className="size-2.5 rounded-full bg-foreground/15" />
            </div>
            {/* Commands wrap on phones instead of scrolling sideways; each line stays selectable as one block. */}
            <pre className="px-4 py-5 font-mono text-[13px] leading-[22px] whitespace-pre-wrap text-foreground sm:px-6 sm:text-[14px] sm:leading-[24px]">
              <code>
                {[...setup.install.cloneCommands, ...setup.commands].map((c) => (
                  <span key={c.command} className="block pb-2 last:pb-0 sm:pb-1">
                    <span className="font-semibold">{c.command}</span>
                    {c.comment && (
                      <>
                        {"  "}
                        <span className="text-muted-foreground">{c.comment}</span>
                      </>
                    )}
                  </span>
                ))}
              </code>
            </pre>
          </div>
          <div className="flex justify-center pt-4 text-[14px] leading-[normal] text-muted-foreground">
            <span className="flex flex-wrap items-center justify-center gap-2">
              {setup.more}
              {setup.moreCommands.map((c) => (
                <code key={c} className="rounded-md bg-foreground/6 px-2 py-1 font-mono text-[12.5px] text-foreground">
                  {c}
                </code>
              ))}
            </span>
          </div>
          </details>
          <div className="flex justify-center pt-4 text-[14px] leading-[normal] text-muted-foreground">
            <a
              href={setup.link.href}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 font-medium text-foreground underline-offset-4 hover:underline"
            >
              {setup.link.icon && <Icon name={setup.link.icon} size={15} />}
              {setup.link.label}
            </a>
          </div>
        </Reveal>
      </Container>
    </section>
  );
}
