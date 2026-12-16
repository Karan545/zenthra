"use client";

import { JobWalkthrough } from "@/components/jobs/JobWalkthrough";

export function JobsTeaserSection() {
  return (
    <section id="how-jobs-work" aria-label="How jobs work"
      className="scroll-mt-20 border-b border-border bg-background-warm py-12 sm:scroll-mt-24 sm:py-16 lg:py-20">
      <div className="page-container">
        <JobWalkthrough />
      </div>
    </section>
  );
}
