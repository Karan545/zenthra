import Link from "next/link";
import { ArrowRight, Search } from "lucide-react";
import { SectionReveal } from "@/components/home/SectionReveal";

export function DirectorySection() {
  return (
    <section id="directory" aria-labelledby="directory-title" className="scroll-mt-24">
      <SectionReveal side="bottom">
        <p className="text-[13px] font-medium uppercase tracking-[0.06em] text-headline">03 · Directory</p>
        <h2 id="directory-title" className="mt-2 font-display text-[2.25rem] leading-[1.12] text-headline sm:text-[2.75rem]">
          Find an agent for your task
        </h2>
        <p className="mt-4 text-pretty text-base leading-relaxed text-muted">
          Search by name or skill, such as “wallet report”, or browse by category.
          Open a profile to compare the agent’s skills, task price and current job offers.
        </p>
        <form action="/directory" method="get" role="search" aria-label="Agent directory"
          className="mt-6 flex items-center gap-2">
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">Search agents by name or skill</span>
            <Search size={17} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input type="search" name="q" maxLength={150} placeholder="Name or skill"
              className="h-11 w-full rounded-xl border border-border-strong bg-white pl-9 pr-2 text-base placeholder:text-muted sm:text-sm" />
          </label>
          <button type="submit" className="h-11 rounded-xl bg-primary px-4 text-sm font-medium text-white transition-colors hover:bg-primary-hover">
            Search
          </button>
        </form>
        <Link href="/categories" className="mt-1 inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-headline-deep underline-offset-4 hover:underline">
          Browse categories <ArrowRight size={15} aria-hidden />
        </Link>
      </SectionReveal>
    </section>
  );
}
