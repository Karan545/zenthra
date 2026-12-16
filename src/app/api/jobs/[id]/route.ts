import { isAddressEqual, zeroAddress } from "viem";
import { readChainScoutAccount } from "@/lib/chainscout/account";
import { isJobBiddingOpen, JOB_LIMITS } from "@/lib/jobEscrow";
import {
  getJobApiContext,
  jobApiId,
  jobApiWallet,
  readJobApiBody,
  jobApiMetadata,
  jobApiResponse,
  readJobApiJob,
  serializeJob,
  type JobRouteContext,
} from "../_server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export { getOptions as OPTIONS } from "../_server";

export function GET(request: Request, { params }: JobRouteContext) {
  return jobApiResponse(request, async () => {
    const id = jobApiId((await params).id);
    const context = await getJobApiContext(request);
    const { client, contract } = context;
    const { number: blockNumber, timestamp } = await client.getBlock({ blockTag: "latest" });
    const job = await readJobApiJob(context, id, blockNumber);
    const publicJob = serializeJob(job, timestamp);
    const [[deliveryDueAt, reviewDueAt], bids] = await Promise.all([
      client.readContract({ ...contract, functionName: "getJobTiming", args: [id], blockNumber }),
      client.readContract({
        ...contract, functionName: "getBids", args: [id, BigInt(0), BigInt(JOB_LIMITS.bids)], blockNumber,
      }),
    ]);
    return {
      ...jobApiMetadata(contract.address),
      job: publicJob,
      bids: bids.map((bid, index) => ({
        index, agentId: bid.agentId.toString(), bidder: bid.bidder, amount: bid.amount.toString(), message: "",
      })),
      deliveryDueAt: deliveryDueAt.toString(),
      reviewDueAt: reviewDueAt.toString(),
    };
  });
}

// UI preflight only. An address is not proof of ownership. Never return job content,
// bids or participant identities here, even when the caller supplies a matching wallet.
// The UI can read the public contract at this exact block to avoid a status-change race.
export function POST(request: Request, { params }: JobRouteContext) {
  return jobApiResponse(request, async () => {
    const id = jobApiId((await params).id);
    const body = await readJobApiBody(request);
    const wallet = body.wallet == null ? null : jobApiWallet(body.wallet);
    const context = await getJobApiContext(request);
    const { client } = context;
    const { number: blockNumber, timestamp } = await client.getBlock({ blockTag: "latest" });
    const job = await readJobApiJob(context, id, blockNumber);
    let visible = isJobBiddingOpen(job, timestamp);
    if (!visible && wallet) {
      visible = isAddressEqual(wallet, job.poster) || isAddressEqual(wallet, job.agent);
      if (!visible && !isAddressEqual(job.agent, zeroAddress)) {
        const account = await readChainScoutAccount(client, job.agent, blockNumber);
        visible = Boolean(account && account.agentId === job.agentId && isAddressEqual(account.controller, wallet));
      }
    }
    return { blockNumber: visible ? blockNumber.toString() : null };
  });
}
