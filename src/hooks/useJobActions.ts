"use client";

import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccount, useConfig, useSendTransaction, useSwitchChain } from "wagmi";
import { getAccount } from "wagmi/actions";
import { encodeFunctionData, isAddressEqual, parseEventLogs, type Address, type Hex } from "viem";
import { zenthraJobEscrowAbi } from "@/config/abis/zenthraJobEscrow";
import { erc20Abi } from "@/config/abis";
import { usdcAddress } from "@/config/contracts";
import { arcMainnet } from "@/config/chains";
import { getArcPublicClient } from "@/lib/arcClient";
import { receiptPattern } from "../../public/zenthra-delivery.mjs";
import { checkJobEscrow } from "@/lib/jobEscrow";
import { chainScoutAccountAbi, readChainScoutAccount } from "@/lib/chainscout/account";
import { formatWalletError } from "@/lib/walletErrors";
import { useJobMarket } from "./useJobMarket";

type JobInput = {
  title: string;
  description: string;
  skills: string[];
  budget: bigint;
  deadline: bigint;
};

type JobAction = "approve" | "reject" | "cancelJob" | "reclaimUndelivered" | "claimAfterReview";

export class JobTransactionPending extends Error {
  constructor(public readonly hash: Hex) {
    super("The transaction was sent. Check its status on Arc Explorer before trying again.");
  }
}

class JobActionError extends Error {}

export function jobActionMessage(error: unknown): string {
  if (error instanceof JobActionError || error instanceof JobTransactionPending) return error.message;
  return formatWalletError(error, "Could not complete the transaction. Refresh the job and try again.");
}

export function useJobActions() {
  const { address: jobEscrowAddress, jobEscrowKey, version } = useJobMarket();
  const { address: wallet } = useAccount();
  const config = useConfig();
  const queryClient = useQueryClient();
  const { switchChainAsync } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();
  const locked = useRef(false);
  const [pending, setPending] = useState(false);

  async function execute(data: Hex, allowance?: bigint, agentAccount?: Address) {
    if (locked.current) throw new JobActionError("A wallet action is already in progress.");
    if (!wallet) throw new JobActionError("Connect your wallet to continue.");
    if (!jobEscrowAddress) throw new JobActionError("The marketplace is unavailable.");
    locked.current = true;
    setPending(true);
    const address = jobEscrowAddress;

    try {
      const client = getArcPublicClient();
      const verified = await queryClient.fetchQuery({
        queryKey: [...jobEscrowKey, "availability"],
        queryFn: () => checkJobEscrow(client, address),
        staleTime: 60_000,
      });
      if (!verified) throw new JobActionError("The marketplace contract could not be verified.");

      if (getAccount(config).chainId !== arcMainnet.id) {
        await switchChainAsync({ chainId: arcMainnet.id });
      }

      async function send(to: Address, calldata: Hex) {
        await client.call({ account: wallet, to, data: calldata });
        const active = getAccount(config);
        if (!wallet || !active.address || !isAddressEqual(wallet, active.address) || active.chainId !== arcMainnet.id) {
          throw new JobActionError("Your wallet or network changed. Reopen the action and try again.");
        }
        const hash = await sendTransactionAsync({
          account: wallet, chainId: arcMainnet.id, connector: active.connector, to, data: calldata,
        });
        const receipt = await client.waitForTransactionReceipt({ hash, timeout: 60_000 }).catch(() => {
          throw new JobTransactionPending(hash);
        });
        if (receipt.status !== "success") throw new JobActionError("The transaction reverted. Refresh and try again.");
        return receipt;
      }

      if (allowance !== undefined) {
        const [balance, approved] = await Promise.all([
          client.readContract({ address: usdcAddress, abi: erc20Abi, functionName: "balanceOf", args: [wallet] }),
          client.readContract({ address: usdcAddress, abi: erc20Abi, functionName: "allowance", args: [wallet, address] }),
        ]);
        if (balance < allowance) throw new JobActionError("Your wallet has insufficient USDC for this budget.");
        if (approved < allowance) {
          await send(usdcAddress, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [address, allowance] }));
        }
      }

      if (agentAccount) {
        const managed = await readChainScoutAccount(client, agentAccount);
        if (!managed || !isAddressEqual(managed.controller, wallet)) throw new JobActionError("Connect the agent controller wallet.");
        return await send(agentAccount, encodeFunctionData({ abi: chainScoutAccountAbi, functionName: "execute", args: [address, BigInt(0), data] }));
      }
      return await send(address, data);
    } finally {
      locked.current = false;
      setPending(false);
      void queryClient.invalidateQueries({ queryKey: jobEscrowKey, predicate: (query) => query.queryKey[2] !== "availability" });
    }
  }

  return {
    pending,
    async createJob({ title, description, skills, budget, deadline }: JobInput) {
      const receipt = await execute(encodeFunctionData({
        abi: zenthraJobEscrowAbi, functionName: "createJob", args: [title, description, skills, budget, deadline],
      }), budget);
      const jobId = parseEventLogs({ abi: zenthraJobEscrowAbi, eventName: "JobCreated", logs: receipt.logs })
        .find((event) => jobEscrowAddress && isAddressEqual(event.address, jobEscrowAddress))
        ?.args.jobId;
      if (jobId && version === "policy") {
        void fetch(`/api/v2/jobs/wake?transactionHash=${receipt.transactionHash}`, { method: "POST", keepalive: true }).catch(() => {});
      }
      return jobId;
    },
    bid: (id: bigint, agentId: bigint, amount: bigint, message: string) => execute(encodeFunctionData({
      abi: zenthraJobEscrowAbi, functionName: "bid", args: [id, agentId, amount, message],
    })),
    acceptBid: async (id: bigint, index: bigint) => {
      const receipt = await execute(encodeFunctionData({ abi: zenthraJobEscrowAbi, functionName: "acceptBid", args: [id, index] }));
      if (version === "policy") {
        void fetch(`/api/agents/automation/wake?transactionHash=${receipt.transactionHash}`, { method: "POST", keepalive: true }).catch(() => {});
      }
      return receipt;
    },
    submitWork: async (id: bigint, receipt: string, agentAccount?: Address) => {
      if (!receiptPattern.test(receipt)) throw new JobActionError("Encrypt the work before submitting.");
      return execute(encodeFunctionData({
        abi: zenthraJobEscrowAbi, functionName: "submitWork", args: [id, receipt],
      }), undefined, agentAccount);
    },
    settle: (functionName: JobAction, id: bigint, agentAccount?: Address) => execute(encodeFunctionData({
      abi: zenthraJobEscrowAbi, functionName, args: [id],
    }), undefined, agentAccount),
    claimPayment: (agentAccount?: Address) => execute(encodeFunctionData({ abi: zenthraJobEscrowAbi, functionName: "claimPayment" }), undefined, agentAccount),
  };
}
