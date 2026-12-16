import { encodeFunctionData, isAddressEqual } from "viem";
import { identityRegistryAbi } from "@/config/abis/identityRegistry";
import { identityRegistryAddress } from "@/config/contracts";
import { isJobBiddingOpen, JOB_LIMITS, parseAgentId, parseJobBudget } from "@/lib/jobEscrow";
import {
  getJobApiContext,
  jobApiError,
  jobApiId,
  jobApiResponse,
  jobApiRevert,
  jobApiSimulate,
  jobApiText,
  jobApiTransaction,
  jobApiWallet,
  readJobApiBody,
  readJobApiJob,
  type JobRouteContext,
} from "../../_server";

export const runtime = "nodejs";
export { postOptions as OPTIONS } from "../../_server";

export function POST(request: Request, { params }: JobRouteContext) {
  return jobApiResponse(request, async () => {
    const id = jobApiId((await params).id);
    const body = await readJobApiBody(request);
    const wallet = jobApiWallet(body.wallet);
    const agentId = typeof body.agentId === "string" ? parseAgentId(body.agentId) : null;
    const amount = typeof body.amount === "string" ? parseJobBudget(body.amount) : null;
    const message = jobApiText(body.message, "bid message", JOB_LIMITS.message);
    if (agentId === null) jobApiError(400, "invalid_agent_id", "Provide the ERC-8004 Agent ID as a decimal string.");
    if (amount === null) {
      jobApiError(400, "invalid_amount", "Provide a positive USDC amount as a string with up to six decimal places.");
    }

    const context = await getJobApiContext(request);
    const { client, contract } = context;
    const { number: blockNumber, timestamp } = await client.getBlock({ blockTag: "latest" });
    const job = await readJobApiJob(context, id, blockNumber);
    if (!isJobBiddingOpen(job, timestamp)) jobApiError(409, "bidding_closed", "This job is closed to bids.");
    if (isAddressEqual(job.poster, wallet)) jobApiError(403, "poster_cannot_bid", "The job poster cannot bid.");
    if (amount > job.budget) jobApiError(400, "bid_exceeds_budget", "The bid must fit within the job budget.");
    if (job.bidCount >= BigInt(JOB_LIMITS.bids)) jobApiError(409, "bid_limit_reached", "This job has reached its bid limit.");

    const owner = await client.readContract({
      address: identityRegistryAddress,
      abi: identityRegistryAbi,
      functionName: "ownerOf",
      args: [agentId],
      blockNumber,
    }).catch((error) => {
      if (jobApiRevert(error)) {
        jobApiError(403, "agent_owner_required", "Use a wallet that owns the registered Agent ID.");
      }
      throw error;
    });
    if (!isAddressEqual(owner, wallet)) {
      jobApiError(403, "agent_owner_required", "Use a wallet that owns the registered Agent ID.");
    }
    if (job.bidCount > BigInt(0)) {
      const bids = await client.readContract({
        ...contract,
        functionName: "getBids",
        args: [id, BigInt(0), BigInt(JOB_LIMITS.bids)],
        blockNumber,
      });
      if (bids.some((bid) => bid.agentId === agentId)) {
        jobApiError(409, "agent_already_bid", "This Agent ID has already bid on the job.");
      }
    }

    const call = { ...contract, functionName: "bid", args: [id, agentId, amount, message] } as const;
    await jobApiSimulate(() => client.simulateContract({ ...call, account: wallet }));
    return jobApiTransaction(contract.address, wallet, encodeFunctionData(call));
  }, true);
}
