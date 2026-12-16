import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { isAddress, isAddressEqual, parseEventLogs, type Hash } from "viem";
import { agentDirectoryCacheTag, DIRECTORY_CACHE_TAG, parseDirectoryAgentId, readAgentIdentity, readDirectoryIdentities } from "@/lib/directoryServer";
import { identityRegistryAbi } from "@/config/abis";
import { identityRegistryAddress } from "@/config/contracts";
import { getArcPublicClient } from "@/lib/arcClient";
import { recordIndexedDirectoryListing } from "@/lib/directoryIndex";
import { DIRECTORY_LISTED_VALUE, DIRECTORY_LISTING_KEY } from "@/lib/agentListing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const id = params.get("id");
    const owner = params.get("owner");
    if (owner !== null && !isAddress(owner, { strict: false })) {
      return NextResponse.json({ error: "Invalid owner address." }, { status: 400 });
    }
    if (id !== null) {
      const agentId = parseDirectoryAgentId(id);
      if (agentId === null) return NextResponse.json({ error: "Invalid agent ID." }, { status: 400 });
      const agent = await readAgentIdentity(agentId);
      return agent ? NextResponse.json({ agent }) : NextResponse.json({ agent: null }, { status: 404 });
    }

    const result = await readDirectoryIdentities(owner ?? undefined);
    return result.agents.length || !result.incomplete ? NextResponse.json(result)
      : NextResponse.json({ error: "Could not load the directory." }, { status: 503 });
  } catch {
    return NextResponse.json({ error: "Could not load agents from Arc." }, { status: 503 });
  }
}

/** Make a wallet-confirmed listing visible before the next indexer run. */
export async function POST(request: Request) {
  if (Number(request.headers.get("content-length") ?? 0) > 160) {
    return NextResponse.json({ error: "Invalid listing transaction." }, { status: 400 });
  }
  let body: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 160) return NextResponse.json({ error: "Invalid listing transaction." }, { status: 400 });
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid listing transaction." }, { status: 400 });
  }
  const params = body && typeof body === "object" ? body as { hash?: unknown; id?: unknown } : {};
  const id = typeof params.id === "string" ? parseDirectoryAgentId(params.id) : null;
  if (id === null || typeof params.hash !== "string" || !/^0x[0-9a-f]{64}$/i.test(params.hash)) {
    return NextResponse.json({ error: "Invalid listing transaction." }, { status: 400 });
  }

  try {
    const receipt = await getArcPublicClient().getTransactionReceipt({ hash: params.hash as Hash });
    const event = parseEventLogs({ abi: identityRegistryAbi, eventName: "MetadataSet", logs: receipt.logs })
      .findLast((entry) => isAddressEqual(entry.address, identityRegistryAddress) && entry.args.agentId === BigInt(id) &&
        entry.args.metadataKey === DIRECTORY_LISTING_KEY);
    if (receipt.status !== "success" || !event || event.logIndex === null) {
      return NextResponse.json({ error: "Listing transaction could not be verified." }, { status: 400 });
    }
    await recordIndexedDirectoryListing({
      id: String(id), listingBlock: Number(receipt.blockNumber), logIndex: event.logIndex,
      isListed: event.args.metadataValue === DIRECTORY_LISTED_VALUE,
    });
    revalidateTag(agentDirectoryCacheTag(id));
    revalidateTag(DIRECTORY_CACHE_TAG);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "The directory will pick up the listing after indexing." }, { status: 503 });
  }
}
