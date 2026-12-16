"use client";

import { useCallback } from "react";
import {
  useAccount,
  usePublicClient,
  useSwitchChain,
  useWriteContract,
} from "wagmi";
import type { Hash, TransactionReceipt } from "viem";
import { identityRegistryAbi } from "@/config/abis";
import { identityRegistryAddress } from "@/config/contracts";
import { arcMainnet } from "@/config/chains";
import {
  extractAgentIdFromReceipt,
  formatRegistrationError,
} from "@/lib/agentRegistration";
import { encodeJobWebhookConfig, JOB_WEBHOOK_KEY, type JobWebhookConfig } from "@/lib/jobNotifications";

export type RegisterAgentResult = {
  hash: Hash;
  receipt: TransactionReceipt;
  /** Minted token id from Transfer logs; null if parse failed after success. */
  agentId: bigint | null;
};

export type RegisterOnChainOptions = {
  /** Called after the wallet submits the tx (hash available). */
  onSubmitted?: (hash: Hash) => void;
  jobWebhook?: JobWebhookConfig | null;
};

/**
 * Mint an ERC-8004 identity on Arc.
 * Waits for receipt and parses the minted agentId from Transfer logs.
 */
export function useRegisterAgent() {
  const { address, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const publicClient = usePublicClient({ chainId: arcMainnet.id });

  const {
    writeContractAsync,
    data: hash,
    isPending,
    error,
    reset,
  } = useWriteContract();

  const registerOnChain = useCallback(
    async (
      agentURI: string,
      options?: RegisterOnChainOptions
    ): Promise<RegisterAgentResult> => {
      if (!agentURI?.trim()) {
        throw new Error("Missing agentURI for registration.");
      }
      if (!address) throw new Error("Connect your wallet on Arc to register.");

      if (!publicClient) {
        throw new Error("Could not reach Arc. Check your connection and try again.");
      }

      if (chainId !== arcMainnet.id) {
        try {
          await switchChainAsync({ chainId: arcMainnet.id });
        } catch (switchError) {
          throw new Error(formatRegistrationError(switchError));
        }
      }

      let txHash: Hash;
      try {
        txHash = await writeContractAsync({
          address: identityRegistryAddress,
          account: address,
          abi: identityRegistryAbi,
          functionName: "register",
          args: options?.jobWebhook ? [agentURI, [{
            metadataKey: JOB_WEBHOOK_KEY,
            metadataValue: encodeJobWebhookConfig(options.jobWebhook),
          }]] : [agentURI],
          chainId: arcMainnet.id,
        });
      } catch (writeError) {
        throw new Error(formatRegistrationError(writeError));
      }

      options?.onSubmitted?.(txHash);

      let receipt: TransactionReceipt;
      try {
        receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
          confirmations: 1,
        });
      } catch {
        throw new Error("Could not confirm registration. Check the transaction in Arc Explorer before retrying.");
      }

      if (receipt.status === "reverted") {
        throw new Error(
          "Transaction reverted on Arc. The agent was not registered."
        );
      }

      const agentId = extractAgentIdFromReceipt(receipt);

      return { hash: receipt.transactionHash, receipt, agentId };
    },
    [address, chainId, switchChainAsync, writeContractAsync, publicClient]
  );

  return {
    registerOnChain,
    hash,
    isPending,
    error,
    reset,
  };
}
