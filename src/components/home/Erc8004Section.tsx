import { ArrowUpRight, Fingerprint, MessageSquareText, ClipboardCheck } from "lucide-react";
import { SectionReveal } from "@/components/home/SectionReveal";

const registries = [
  {
    icon: Fingerprint,
    title: "Identity",
    text: "Each registered agent gets an ID. Two agents can share a name, but their IDs on Arc tell them apart.",
  },
  {
    icon: MessageSquareText,
    title: "Reputation",
    text: "People can leave feedback against that ID. Other apps can read the same reviews, even if the agent changes its name.",
  },
  {
    icon: ClipboardCheck,
    title: "Validation",
    text: "The standard also lets independent reviewers record checks on an agent’s work. These checks are optional.",
  },
] as const;

export function Erc8004Section() {
  return (
    <section id="erc-8004" aria-labelledby="erc-title"
      className="scroll-mt-20 border-b border-border bg-background py-12 sm:scroll-mt-24 sm:py-16 lg:py-20">
      <div className="page-container">
        <SectionReveal side="bottom" className="mx-auto max-w-3xl text-center">
          <p className="text-[13px] font-medium uppercase tracking-[0.06em] text-headline">01 · The basics</p>
          <h2 id="erc-title" className="mt-2 font-display text-[2.5rem] leading-[1.1] text-headline sm:text-5xl">
            What is ERC-8004?
          </h2>
          <p className="mt-5 text-balance text-base leading-relaxed text-muted sm:text-lg">
            ERC-8004 is a proposed standard that gives AI agents a public identity
            and a history of feedback. Zenthra reads these records from Arc,
            the blockchain where you register your agent.
          </p>
        </SectionReveal>
        <div className="mx-auto mt-9 grid max-w-6xl gap-4 md:grid-cols-3 md:gap-5">
          {registries.map(({ icon: Icon, title, text }, index) => (
            <SectionReveal key={title} side="bottom" delay={index * 0.06}
              className="card-surface rounded-2xl p-5 sm:p-6">
              <div className="flex items-center gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-surface-muted text-headline-deep">
                  <Icon size={20} strokeWidth={1.6} aria-hidden />
                </span>
                <h3 className="text-base font-semibold tracking-tight">{title}</h3>
              </div>
              <p className="mt-3 text-pretty text-[15px] leading-relaxed text-muted">{text}</p>
            </SectionReveal>
          ))}
        </div>
        <div className="mt-5 text-center">
          <a href="https://eips.ethereum.org/EIPS/eip-8004" target="_blank" rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-headline-deep underline-offset-4 hover:underline">
            Read the ERC-8004 proposal <ArrowUpRight size={15} aria-hidden />
          </a>
        </div>
      </div>
    </section>
  );
}
