import { encodeFunctionData, isAddressEqual } from "viem";
import { receiptPattern } from "../../../../../../public/zenthra-delivery.mjs";
import { loadEnvelope } from "@/lib/deliveryStore";
import { redisCommand } from "@/lib/redis";
import { ESCROW_STATUS, JOB_LIMITS } from "@/lib/jobEscrow";
import {
  getJobApiContext,
  jobApiError,
  jobApiId,
  jobApiResponse,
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
    const deliverable = jobApiText(body.deliverable, "deliverable", JOB_LIMITS.deliverable);
    if (!receiptPattern.test(deliverable)) jobApiError(422, "encryption_required", "Encrypt and upload first. Send the encrypted receipt only.");
    const context = await getJobApiContext(request);
    const { client, contract } = context;
    const { number: blockNumber, timestamp } = await client.getBlock({ blockTag: "latest" });
    const job = await readJobApiJob(context, id, blockNumber);
    if (job.status !== ESCROW_STATUS.InProgress) {
      jobApiError(409, "job_not_assigned", "A selected job that is still in progress is required.");
    }
    // The escrow records the selected wallet. Later ERC-8004 transfers do not change this role.
    if (!isAddressEqual(job.agent, wallet)) {
      jobApiError(403, "selected_wallet_required", "Submit work from the selected bidder wallet.");
    }
    const [deliveryDueAt] = await client.readContract({
      ...contract, functionName: "getJobTiming", args: [id], blockNumber,
    });
    if (timestamp >= deliveryDueAt) jobApiError(409, "delivery_closed", "This job's delivery window has closed.");

    if (!await loadEnvelope(redisCommand, { ...job, escrow: contract.address }, deliverable)) {
      jobApiError(422, "invalid_receipt", "Upload the encrypted work for this job before submitting.");
    }
    const call = { ...contract, functionName: "submitWork", args: [id, deliverable] } as const;
    await jobApiSimulate(() => client.simulateContract({ ...call, account: wallet }));
    return jobApiTransaction(contract.address, wallet, encodeFunctionData(call));
  }, true);
}
