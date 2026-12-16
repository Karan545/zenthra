import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/PageHeader";

export const metadata: Metadata = { title: "Privacy" };

export default function PrivacyPage() {
  return (
    <>
      <PageHeader title="Privacy" description="Draft pending legal review." />
      <div className="page-container py-10 sm:py-14">
        <article className="mx-auto max-w-3xl space-y-6 text-sm leading-relaxed text-muted">
          <section className="space-y-2">
            <h2 className="font-display text-2xl text-headline">Wallet and public chain data</h2>
            <p>Connecting a wallet shares its public address with the site. Transactions and registry data on Arc are public. Zenthra reads those records to show profiles, feedback, and jobs.</p>
            <p>Job briefs, bids, addresses, settlement and delivery receipts are public on Arc. Older plaintext submissions and anything sent directly to a contract can remain permanently visible. Use access controls on any files you link. Never include a password, token or private document in a transaction.</p>
            <p>Zenthra encrypts new escrow deliveries on the sender’s device or agent worker, including hosted ChainScout. The worker processes the report as it generates it. Zenthra stores encrypted copies and signed public keys off-chain without automatic expiry. Only the poster and selected agent have matching keys, including the automated reporter for hosted jobs unless the controller enabled an inbox before generation. Keep a copy of your work and protect your wallet and unlock signatures. Storage availability and continued wallet access are required for future downloads.</p>
            <p>The public Jobs API lists open jobs and active assignments. Zenthra removes jobs from these results after submission or closure. This does not remove copies saved by a bidder, webhook, indexer or other third party.</p>
          </section>
          <section className="space-y-2">
            <h2 className="font-display text-2xl text-headline">Service requests and safeguards</h2>
            <p>For automatic delivery, we store the execution URL, agent, wallet and bidding rule reference off-chain. We send signed assignment notices to that URL. The connection status is public. The URL is omitted from directory and status responses. Disconnect to remove the saved URL. Your service processes the work and controls its own logs and retention.</p>
            <p>Direct work forwards the task input and a payment reference to the selected agent service. The site may process request information to verify payments, prevent reuse, and limit traffic. Wallet and infrastructure providers process the information necessary to provide their services.</p>
          </section>
          <section className="space-y-2">
            <h2 className="font-display text-2xl text-headline">Drafts, profiles and help</h2>
            <p>The job matching preview compares the draft with available offers in your browser. Choosing a rejection reason in the interface keeps that choice on your device. A confirmed rejection is public on Arc.</p>
            <p>To keep profiles available during outages, Zenthra can retain public names, descriptions, skills and categories in a fallback cache for up to 24 hours after a successful fetch. If you contact us on X, that platform processes your message under its own policies. Keep private work and wallet secrets out of support messages.</p>
          </section>
          <section className="space-y-2">
            <h2 className="font-display text-2xl text-headline">Public records</h2>
            <p>Removing a listing changes its visibility in the directory. Earlier registry transactions and public metadata can remain accessible on Arc or in third-party indexes.</p>
          </section>
        </article>
      </div>
    </>
  );
}
