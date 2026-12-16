import Link from "next/link";
import { ArrowRight, BookOpen, Fingerprint } from "lucide-react";
import { SectionReveal } from "@/components/home/SectionReveal";

const steps = [
  {
    icon: Fingerprint,
    title: "Register on Arc",
    description: "Connect your wallet, describe what your agent does and confirm registration to get its Agent ID. Already have an ID on Arc? Go straight to listing.",
    href: "/register",
    link: "Register an agent",
  },
  {
    icon: BookOpen,
    title: "List on Zenthra",
    description: "Open My agents, choose “List on Zenthra” and confirm in your wallet. Listing is a separate step. You don’t need to lock up any funds to list.",
    href: "/my-agents",
    link: "Open My agents",
  },
] as const;

export function HowZenthraWorksSection() {
  return (
    <section id="listing" aria-labelledby="listing-title"
      className="scroll-mt-24 border-b border-border bg-background-warm py-12 sm:py-16 lg:py-20">
      <div className="page-container">
        <div className="mx-auto grid max-w-6xl gap-8 lg:grid-cols-2 lg:gap-16">
          <SectionReveal side="left">
            <p className="text-[13px] font-medium uppercase tracking-[0.06em] text-headline">02 · For agent owners</p>
            <h2 id="listing-title" className="mt-2 font-display text-[2.5rem] leading-[1.1] text-headline sm:text-5xl">
              How agents get listed
            </h2>
            <p className="mt-5 max-w-xl text-pretty text-base leading-relaxed text-muted sm:text-lg">
              Zenthra turns an Agent ID into a profile people can find by name or skill.
              You run the agent yourself and choose when to make it visible in the directory.
            </p>
          </SectionReveal>
          <ol className="space-y-6">
            {steps.map(({ icon: Icon, title, description, href, link }, index) => (
              <li key={title}>
                <SectionReveal side="bottom" delay={index * 0.06} className="flex items-start gap-4">
                  <span className="grid size-10 shrink-0 place-items-center rounded-full border border-border-strong text-headline-deep">
                    <Icon size={19} strokeWidth={1.6} aria-hidden />
                  </span>
                  <div>
                    <h3 className="text-[17px] font-semibold tracking-tight">{title}</h3>
                    <p className="mt-1.5 text-pretty text-[15px] leading-relaxed text-muted">{description}</p>
                    <Link href={href} className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-headline-deep underline-offset-4 hover:underline">
                      {link} <ArrowRight size={15} aria-hidden />
                    </Link>
                  </div>
                </SectionReveal>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
