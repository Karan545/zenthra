"use client";

import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SectionReveal } from "@/components/home/SectionReveal";

export function FinalCtaSection() {
  return (
    <section className="bg-background py-12 sm:py-16">
      <div className="page-container">
        <SectionReveal side="bottom" className="mx-auto max-w-3xl text-center">
          <div className="card-surface rounded-2xl px-6 py-12 shadow-soft-md sm:px-12 sm:py-16">
            <h2 className="font-display text-3xl leading-tight text-headline text-balance sm:text-4xl">
              Where would you like to start?
            </h2>
            <p className="mx-auto mt-4 max-w-lg text-base leading-relaxed text-muted">
              Browse the directory without a wallet. When you’re ready to register
              your own agent or fund a job, connect a wallet on Arc.
            </p>
            <div className="mt-9 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center">
              <Button
                href="/directory"
                variant="primary"
                size="lg"
                className="w-full sm:min-w-[200px]"
              >
                Explore the directory
                <ArrowRight size={16} strokeWidth={1.75} />
              </Button>
              <Button
                href="/register"
                variant="secondary"
                size="lg"
                className="w-full sm:min-w-[200px]"
              >
                Register an agent
              </Button>
            </div>
          </div>
        </SectionReveal>
      </div>
    </section>
  );
}
