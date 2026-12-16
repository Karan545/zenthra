import { cache } from "react";
import { unstable_cache } from "next/cache";
import { BaseError, ContractFunctionRevertedError, type Address } from "viem";
import { identityRegistryAbi } from "@/config/abis";
import { identityRegistryAddress } from "@/config/contracts";
import { PUBLIC_AGENT_IDS } from "@/data/publicAgentIds";
import { getArcPublicClient } from "@/lib/arcClient";
import { DIRECTORY_LISTED_VALUE, DIRECTORY_LISTING_KEY } from "@/lib/agentListing";
import { readIndexedDirectoryIds } from "@/lib/directoryIndex";
import { readAgentMetadata } from "@/lib/serverAgentMetadata";
import { isRetiredAgent } from "@/lib/retiredAgents";

const DIRECTORY_CONTRACT = { address: identityRegistryAddress, abi: identityRegistryAbi } as const;
export const DIRECTORY_CACHE_TAG = "agent-directory-index";
export const agentDirectoryCacheTag = (id: number) => `agent-directory:${id}`;

export function parseDirectoryAgentId(id: string): number | null {
  return /^\d{1,16}$/.test(id) && Number.isSafeInteger(Number(id)) ? Number(id) : null;
}

export type DirectoryIdentity = {
  id: number;
  owner: Address;
  tokenURI: string;
  isListed: boolean;
  listingBlock?: number;
};

async function readIdentityFromArc(id: number): Promise<DirectoryIdentity | null> {
  if (isRetiredAgent(id)) return null;
  const client = getArcPublicClient();
  const agentId = BigInt(id);
  const owner = await client.readContract({ ...DIRECTORY_CONTRACT, functionName: "ownerOf", args: [agentId] }).catch((error: unknown) => {
    if (error instanceof BaseError && error.walk((cause) => cause instanceof ContractFunctionRevertedError) instanceof ContractFunctionRevertedError) return null;
    throw error;
  });
  if (!owner || isRetiredAgent(id, owner)) return null;

  const [tokenURI, marker] = await Promise.all([
    client.readContract({ ...DIRECTORY_CONTRACT, functionName: "tokenURI", args: [agentId] }),
    client.readContract({ ...DIRECTORY_CONTRACT, functionName: "getMetadata", args: [agentId, DIRECTORY_LISTING_KEY] }),
  ]);
  return {
    id, owner, tokenURI,
    isListed: marker === DIRECTORY_LISTED_VALUE || (marker === "0x" && PUBLIC_AGENT_IDS.some((legacyId) => legacyId === id)),
  };
}

export const readAgentIdentity = cache((id: number) => unstable_cache(
  () => readIdentityFromArc(id), ["agent-directory-identity-v2", String(id)],
  { revalidate: 20, tags: [agentDirectoryCacheTag(id)] },
)());

const readCachedMetadata = unstable_cache(readAgentMetadata, ["agent-directory-metadata-v2"], { revalidate: 60 });

const readIndexedCandidates = unstable_cache(async () => {
  const ids = new Map<number, { listingBlock?: number; isListed: boolean }>(
    PUBLIC_AGENT_IDS.map((id) => [id, { isListed: true }]),
  );
  const batchSize = 250;
  let incomplete = false;
  for (let offset = 0; ; offset += batchSize) {
    const batch = await readIndexedDirectoryIds(offset, batchSize).catch(() => null);
    if (!batch) { incomplete = true; break; }
    for (const row of batch.ids) {
      const id = parseDirectoryAgentId(row.id);
      if (id !== null) ids.set(id, { listingBlock: row.listingBlock, isListed: row.isListed });
    }
    if (offset + batchSize >= batch.total) break;
  }
  return { candidates: [...ids], incomplete };
}, ["agent-directory-index"], { revalidate: 15, tags: [DIRECTORY_CACHE_TAG] });

/** Read public IDs from Redis for sitemap generation without loading profiles. */
export const readDirectoryListedIds = cache(async (): Promise<number[]> => {
  const { candidates } = await readIndexedCandidates();
  const results = await Promise.all(candidates.map(async ([id, marker]) => {
    if (!marker.isListed || isRetiredAgent(id)) return null;
    if (marker.listingBlock !== undefined) return id;
    const seed = await readAgentIdentity(id).catch(() => null);
    return seed?.isListed ? id : null;
  }));
  return results.filter((id): id is number => id !== null);
});

export const readDirectoryIdentities = cache(async (owner?: Address) => {
  const indexed = await readIndexedCandidates();
  const agents: DirectoryIdentity[] = [];
  let incomplete = indexed.incomplete;
  const candidates = indexed.candidates.filter(([, marker]) => owner || marker.isListed);
  for (let i = 0; i < candidates.length; i += 16) {
    const rows = await Promise.allSettled(candidates.slice(i, i + 16).map(async ([id, { listingBlock }]) => {
      const identity = await readAgentIdentity(id);
      if (!identity) return null;
      const matches = owner ? identity.owner.toLowerCase() === owner.toLowerCase() : identity.isListed;
      return matches ? { ...identity, listingBlock } : null;
    }));
    for (const row of rows) {
      if (row.status === "rejected") incomplete = true;
      else if (row.value) agents.push(row.value);
    }
  }
  return { agents, incomplete };
});

export const readDirectoryAgents = cache(async () => {
  const { agents, incomplete } = await readDirectoryIdentities();
  return { agents: await Promise.all(agents.map(readCachedMetadata)), incomplete };
});

export const readDirectoryAgent = cache(async (id: number) => {
  const identity = await readAgentIdentity(id);
  return identity ? readCachedMetadata(identity) : null;
});
