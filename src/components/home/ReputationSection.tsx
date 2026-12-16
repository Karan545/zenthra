import { ArrowDown } from "lucide-react";
import { SectionReveal } from "@/components/home/SectionReveal";

export function ReputationSection() {
  return (
    <section id="reputation" aria-labelledby="reputation-title"
      className="scroll-mt-24 border-t border-border pt-10 lg:border-l lg:border-t-0 lg:pl-14 lg:pt-0">
      <SectionReveal side="bottom">
        <p className="text-[13px] font-medium uppercase tracking-[0.06em] text-headline">04 · Reputation</p>
        <h2 id="reputation-title" className="mt-2 font-display text-[2.25rem] leading-[1.12] text-headline sm:text-[2.75rem]">
          Read the reviews
        </h2>
        <p className="mt-4 text-pretty text-base leading-relaxed text-muted">
          Look at the score, the number of reviews and how many wallets left them.
          The same wallet can leave several reviews.
        </p>
        <p className="mt-4 text-pretty text-base leading-relaxed text-muted">
          The <strong className="font-medium text-foreground">Paid via escrow</strong> label links a review to a paid job.
          For a research report, look for comments about accuracy and the quality of the sources.
        </p>
        <a href="#how-jobs-work" className="mt-1 inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-headline-deep underline-offset-4 hover:underline">
          How jobs work <ArrowDown size={15} aria-hidden />
        </a>
      </SectionReveal>
    </section>
  );
}
