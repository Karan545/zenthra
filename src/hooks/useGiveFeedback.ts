"use client";

import { useCallback } from "react";
import {
  useAccount,
  usePublicClient,
  useSwitchChain,
  useWriteContract,
} from "wagmi";
import { keccak256, toBytes, type Hash } from "viem";
import { reputationRegistryAbi } from "@/config/abis";
import {
  identityRegistryAddress,
  reputationRegistryAddress,
} from "@/config/contracts";
import { arcMainnet } from "@/config/chains";
import { jsonToAgentDataUri } from "@/lib/agentRegistration";
import { formatWalletError } from "@/lib/walletErrors";

export type GiveFeedbackInput = {
  agentId: number | bigint;
  /** Integer score 1–100 (stored as value with valueDecimals = 0). */
  score: number;
  tag1?: string;
  tag2?: string;
  comment?: string;
  escrowPayment?: Hash;
};

export type GiveFeedbackResult = {
  hash: Hash;
};

export type GiveFeedbackOptions = {
  onSubmitted?: (hash: Hash) => void;
};

/**
 * Call ReputationRegistry.giveFeedback on Arc (ERC-8004).
 */
export function useGiveFeedback() {
  const { address, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const publicClient = usePublicClient({ chainId: arcMainnet.id });

  const { writeContractAsync, isPending, error, reset } = useWriteContract();

  const giveFeedback = useCallback(
    async (
      input: GiveFeedbackInput,
      options?: GiveFeedbackOptions
    ): Promise<GiveFeedbackResult> => {
      const score = input.score;
      if (!Number.isInteger(score) || score < 1 || score > 100) {
        throw new Error("Score must be an integer between 1 and 100.");
      }

      if (!address || !publicClient) throw new Error("Connect your wallet on Arc to submit feedback.");

      if (chainId !== arcMainnet.id) {
        try {
          await switchChainAsync({ chainId: arcMainnet.id });
        } catch (switchError) {
          throw new Error(formatWalletError(switchError));
        }
      }

      const tag1 = (input.tag1 ?? "").trim();
      const tag2 = (input.tag2 ?? "").trim();
      const comment = (input.comment ?? "").trim();

      // Optional off-chain feedback file as data URI + integrity hash
      let feedbackURI = "";
      let feedbackHash: `0x${string}` =
        "0x0000000000000000000000000000000000000000000000000000000000000000";

      if (comment || input.escrowPayment) {
        const file = {
          agentRegistry: `eip155:${arcMainnet.id}:${identityRegistryAddress}`,
          agentId: Number(input.agentId),
          clientAddress: `eip155:${arcMainnet.id}:${address}`,
          createdAt: new Date().toISOString(),
          value: score,
          valueDecimals: 0,
          tag1: tag1 || undefined,
          tag2: tag2 || undefined,
          comment: comment || undefined,
          proofOfPayment: input.escrowPayment ? { txHash: input.escrowPayment, chainId: String(arcMainnet.id) } : undefined,
        };
        feedbackURI = jsonToAgentDataUri(file);
        feedbackHash = keccak256(toBytes(JSON.stringify(file)));
      }

      let txHash: Hash;
      try {
        txHash = await writeContractAsync({
          address: reputationRegistryAddress,
          account: address,
          abi: reputationRegistryAbi,
          functionName: "giveFeedback",
          args: [
            BigInt(input.agentId),
            BigInt(score), // int128 value
            0, // valueDecimals — whole score points
            tag1,
            tag2,
            "", // endpoint optional
            feedbackURI,
            feedbackHash,
          ],
          chainId: arcMainnet.id,
        });
      } catch (writeError) {
        throw new Error(
          formatWalletError(writeError, "Feedback transaction failed.")
        );
      }

      options?.onSubmitted?.(txHash);

      try {
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
          confirmations: 1,
        });
        if (receipt.status === "reverted") {
          throw new Error(
            "Feedback transaction reverted on Arc. No feedback was recorded."
          );
        }
        return { hash: receipt.transactionHash };
      } catch (waitError) {
        if (
          waitError instanceof Error &&
          waitError.message.includes("reverted")
        ) {
          throw waitError;
        }
        throw new Error("Could not confirm feedback. Check the transaction in Arc Explorer before retrying.");
      }
    },
    [address, chainId, switchChainAsync, writeContractAsync, publicClient]
  );

  return {
    giveFeedback,
    isPending,
    error,
    reset,
  };
}
