import { isPublicHttpsUrl } from "@/lib/agentWork";
import { PublicHttpsRequestError, publicHttpsEndpoint } from "@/lib/publicHttpsRequest";

export class WorkEndpointError extends Error {
  readonly timedOut: boolean;

  constructor(timedOut = false) {
    super("Could not complete the agent HTTPS request.");
    this.timedOut = timedOut;
  }
}

export async function requestPublicWorkUrl(
  value: string,
  options: {
    timeout: number;
    maxBytes: number;
    body?: string;
    payment?: string;
    payerProof?: { payer: string; signature: string };
  },
): Promise<{ status: number; text: string }> {
  if (!isPublicHttpsUrl(value)) throw new WorkEndpointError();
  const headers: Record<string, string> = options.body === undefined ? { Accept: "application/json" } : {
    Accept: "application/json, text/plain",
    "Content-Type": "application/json",
    "Content-Length": String(Buffer.byteLength(options.body)),
    ...(options.payment === undefined ? {} : { "X-Payment": options.payment }),
    ...(options.payerProof ? {
      "X-Payment-Payer": options.payerProof.payer,
      "X-Payment-Proof": options.payerProof.signature,
    } : {}),
  };
  try {
    const { status, text } = await publicHttpsEndpoint(new URL(value))({ ...options, headers });
    return { status, text };
  } catch (error) {
    throw new WorkEndpointError(error instanceof PublicHttpsRequestError && error.timedOut);
  }
}
