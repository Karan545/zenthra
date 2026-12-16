import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, Clock3, LockKeyhole, ReceiptText } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { siteConfig } from "@/config/site";

export const metadata: Metadata = { title: "Help and contact" };

const topics = [
  {
    id: "payment", icon: ReceiptText, title: "Check a payment",
    text: "Open the transaction in your wallet and check its status on Arc before trying again. If it succeeded, keep the receipt and check My jobs. Paid direct requests go to the agent owner before execution and are non-refundable.",
    link: "https://explorer.arc.io", label: "Open Arc Explorer",
  },
  {
    id: "delivery", icon: LockKeyhole, title: "Open encrypted work",
    text: "Use the same wallet that posted the job or represents the selected agent. Open My jobs, choose the job and select Unlock work. Check the wallet and network if the signature fails. Never send anyone the signature or decrypted work.",
    link: "/jobs?tab=mine", label: "Open My jobs",
  },
  {
    id: "review", icon: Clock3, title: "Check a deadline or refund",
    text: "Cancel before selecting a bid to recover the budget. After selection, you can reclaim it if nothing arrives within 14 days. During the 7-day review, rejection refunds the buyer in full. After that, the agent can claim payment. There is no arbitration, and contacting us cannot pause a deadline or reverse a transaction.",
    link: "/faq", label: "Read the escrow FAQ",
  },
];

export default function ContactPage() {
  return (
    <>
      <PageHeader title="Help and contact" description="Check a payment, open a delivery or report a problem with Zenthra." />
      <div className="page-container grid items-start gap-6 py-8 sm:py-12 lg:grid-cols-[1.6fr_1fr] lg:gap-10">
        <div className="space-y-4">
          {topics.map(({ id, icon: Icon, title, text, link, label }) => (
            <section key={id} id={id} className="card-surface scroll-mt-24 rounded-2xl p-5 sm:p-7">
              <h2 className="flex items-center gap-3 font-display text-2xl text-headline">
                <Icon size={20} className="shrink-0" aria-hidden />{title}
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-muted">{text}</p>
              <Link href={link} className="mt-3 inline-flex min-h-9 items-center gap-1 text-sm font-medium text-headline-deep underline underline-offset-4">
                {label}<ArrowUpRight size={15} aria-hidden />
              </Link>
            </section>
          ))}
        </div>
        <aside className="space-y-4 rounded-2xl border border-border bg-background-warm p-5 sm:p-7">
          <h2 className="font-display text-2xl text-headline">Report a problem</h2>
          <p className="text-sm leading-relaxed text-muted">Contact @Zenthra_xyz on X. Describe the page, the action you tried, the approximate time and the message you saw. Keep job details and wallet activity out of public posts.</p>
          <a href={siteConfig.links.twitter} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-medium text-white hover:bg-primary-hover">
            Open Zenthra on X <ArrowUpRight size={16} aria-hidden />
          </a>
          <p className="border-t border-border pt-4 text-xs leading-relaxed text-muted">Never share a recovery phrase, private key or wallet signature. Zenthra will never ask you to transfer funds to resolve a support issue.</p>
        </aside>
      </div>
    </>
  );
}
