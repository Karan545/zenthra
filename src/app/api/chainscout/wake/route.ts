import { after } from "next/server";
import { isAddressEqual, parseEventLogs, TransactionReceiptNotFoundError, type Hex } from "viem";
import { zenthraJobEscrowAbi } from "@/config/abis/zenthraJobEscrow";
import { hostedRelayClient, hostedRelayConfig } from "@/lib/hostedPolicyRelay.mjs";
import { activeEnrollment, deliveryController } from "@/lib/chainscout/enrollment.mjs";
import { chainScoutBoard } from "@/lib/chainscout/account";
import { runChainScoutDelivery } from "@/lib/chainscout/delivery.mjs";
import { consumeRateLimit } from "@/lib/rateLimit";
import { wakeEndpoint } from "@/lib/execution";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const headers = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const hash = new URL(request.url).searchParams.get("transactionHash");
  if (!hash || !/^0x[\da-f]{64}$/i.test(hash)) return Response.json({ error: "Provide the bid acceptance transaction hash." }, { status: 400, headers });
  const controller = deliveryController();
  try {
    const rate = await consumeRateLimit(request, { namespace: "chainscout-wake", limit: 12, windowSeconds: 60 });
    if (!rate.allowed) return Response.json({ error: "Try again shortly." }, { status: 429, headers: { ...headers, "Retry-After": String(rate.retryAfter) } });
    const binding = await activeEnrollment(controller);
    const client = hostedRelayClient(hostedRelayConfig());
    const receipt = await client.getTransactionReceipt({ hash: hash as Hex });
    const accepted = parseEventLogs({ abi: zenthraJobEscrowAbi, eventName: "BidAccepted", logs: receipt.logs })
      .find(log => isAddressEqual(log.address, chainScoutBoard));
    if (receipt.status !== "success" || !accepted) return Response.json({ error: "This transaction did not select a bid." }, { status: 422, headers });
    const hostedTest = binding && accepted.args.agentId === BigInt(binding.agentId) && isAddressEqual(accepted.args.agent, binding.account);
    const once = await consumeRateLimit(request, { namespace: "chainscout-accepted", identity: accepted.args.jobId.toString(), limit: 1, windowSeconds: 300 });
    if (once.allowed) after(async () => {
      try {
        const confirmed = await client.waitForTransactionReceipt({ hash: hash as Hex, confirmations: 3, timeout: 8_000 });
        if (confirmed.blockHash !== receipt.blockHash || confirmed.transactionHash !== receipt.transactionHash) return;
        if (hostedTest) await runChainScoutDelivery(accepted.args.jobId);
        else await wakeEndpoint(String(accepted.args.agentId), String(accepted.args.jobId), String(receipt.blockNumber));
      } catch { console.warn("The scheduled scan will retry encrypted delivery."); }
    });
    return Response.json({ queued: true }, { status: 202, headers });
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) return Response.json({ error: "The acceptance has not confirmed yet." }, { status: 404, headers });
    return Response.json({ error: "Delivery detection is temporarily unavailable." }, { status: 503, headers });
  }
}
