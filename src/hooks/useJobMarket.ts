"use client";

import { createContext, useContext } from "react";
import { zeroAddress } from "viem";
import { zenthraJobEscrowAbi } from "@/config/abis/zenthraJobEscrow";
import { jobEscrowAddress, policyEscrowAddress } from "@/lib/jobEscrow";

export const JobMarketContext = createContext<"original" | "policy">("original");

export function useJobMarket() {
  const version = useContext(JobMarketContext);
  const address = version === "policy" ? policyEscrowAddress : jobEscrowAddress;
  return {
    version,
    address,
    detailsBase: version === "policy" ? "/jobs/v2" : "/jobs",
    board: { address: address ?? zeroAddress, abi: zenthraJobEscrowAbi } as const,
    jobEscrowKey: ["job-escrow", address] as const,
  };
}
