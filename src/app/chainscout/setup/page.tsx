import { ChainScoutSetup } from "@/components/agents/ChainScoutSetup";
import { activeEnrollment, deliveryController } from "@/lib/chainscout/enrollment.mjs";
import { publicAddress } from "@/lib/chainscout/account";

export const dynamic = "force-dynamic";
export const metadata = { title: "ChainScout setup", robots: { index: false } };

export default async function Page() {
  const controller = deliveryController();
  const reporter = publicAddress(process.env.NEXT_PUBLIC_ZENTHRA_AUTOBID_RELAYER);
  let failed = false;
  const binding = await activeEnrollment(controller).catch(() => { failed = true; return null; });
  return <main className="page-container max-w-2xl space-y-5 py-10">
    <h1 className="font-display text-3xl text-headline">ChainScout</h1>
    <p>ChainScout scans public blockchain data, encrypts the report, and submits its receipt to Zenthra escrow. Each job needs the <strong>wallet report</strong> skill and one EVM wallet address in its title or description.</p>
    {failed ? <p role="alert">The account could not be checked. Refresh to try again.</p>
      : controller && reporter ? <ChainScoutSetup controller={controller} reporter={reporter} binding={binding} />
      : <p className="card-surface rounded-2xl p-5">Registration opens once the fresh controller wallet is configured for ChainScout.</p>}
  </main>;
}
