/**
 * Canonical agent model for Directory, Profile, Jobs, and Registration.
 */
export type Agent = {
  id: number;
  name: string;
  description: string;
  image?: string;
  capabilities: string[];
  /**
   * Directory category slugs (e.g. "coding", "finance").
   * Used for category pages; also mirrored into on-chain capabilities on list.
   */
  categories?: string[];
  reputation: number;
  /** Absent when the registration does not advertise a task price. Zero is explicit. */
  pricePerTask?: number;
  metadataStatus?: "stale" | "unavailable";
  testAgent?: boolean;
  owner: string;
  x402Endpoint?: string;
  /** True when minted via Identity Registry and/or known on-chain. */
  isOnChain?: boolean;
  /** Shown in the Zenthra directory. */
  isListedOnZenthra?: boolean;
  /** Block containing the directory metadata update, when known. */
  listingBlock?: number;
  /** Curator featured flag. */
  isFeatured?: boolean;
  /** Registration tx hash when known. */
  txHash?: string;
  /** List-on-Zenthra tx hash when known. */
  listTxHash?: string;
  /** ISO timestamp when saved locally after mint. */
  registeredAt?: string;
  /** Unix seconds when listed on curator (if known). */
  listedAt?: number;

};

export type AgentCardData = Agent;

export type AgentStatus = "online" | "busy" | "offline" | "unknown";

export type AgentMetadata = {
  name?: string;
  description?: string;
  image?: string;
  capabilities?: string[];
  categories?: string[];
  attributes?: Array<{
    trait_type?: string;
    value?: string | number | boolean;
  }>;
  reputation?: number;
  price?: string | number;
  pricing?: { pricePerTask?: number | string };
  status?: AgentStatus;
};

/** Multi-step registration form state */
export type AgentRegistrationDraft = {
  name: string;
  description: string;
  image: string;
  /** Skill tags */
  capabilities: string[];
  /** Category slugs from CATEGORIES */
  categories: string[];
  pricePerTask: string;
  x402Endpoint: string;
  jobWebhookUrl?: string;
  jobWebhookKeywords?: string;
};
