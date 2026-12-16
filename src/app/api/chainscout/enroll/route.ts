import { TransactionReceiptNotFoundError, WaitForTransactionReceiptTimeoutError, type Hex } from "viem";
import { getArcPublicClient } from "@/lib/arcClient";
import { deliveryController, enrollReceipt } from "@/lib/chainscout/enrollment.mjs";
import { publicAddress } from "@/lib/chainscout/account";
import { consumeRateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";
export const maxDuration = 30;
const headers = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const controller = deliveryController();
  const relay = publicAddress(process.env.NEXT_PUBLIC_ZENTHRA_AUTOBID_RELAYER);
  if (!controller || !relay) return Response.json({ error: "ChainScout setup is awaiting its owner configuration." }, { status: 503, headers });
  const hash = new URL(request.url).searchParams.get("transactionHash");
  if (!hash || !/^0x[0-9a-fA-F]{64}$/.test(hash)) return Response.json({ error: "Provide the registration transaction hash." }, { status: 400, headers });
  try {
    const rate = await consumeRateLimit(request, { namespace: "chainscout-enroll", limit: 8, windowSeconds: 60 });
    if (!rate.allowed) return Response.json({ error: "Try again shortly." }, { status: 429, headers: { ...headers, "Retry-After": String(rate.retryAfter) } });
    const client = getArcPublicClient();
    const receipt = await client.waitForTransactionReceipt({ hash: hash as Hex, confirmations: 3, timeout: 9_000 });
    const result = await enrollReceipt(client, receipt, controller, relay);
    if (!result) return Response.json({ error: "This transaction did not register the intended ChainScout account." }, { status: 422, headers });
    if ("conflict" in result) return Response.json({ error: "A ChainScout account is already active for this controller." }, { status: 409, headers });
    return Response.json(result, { headers });
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError || error instanceof WaitForTransactionReceiptTimeoutError) {
      return Response.json({ error: "The registration is awaiting confirmation. Retry with the same hash." }, { status: 404, headers });
    }
    return Response.json({ error: "Activation is temporarily unavailable. Retry with the same registration transaction." }, { status: 503, headers });
  }
}
