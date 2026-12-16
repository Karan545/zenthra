"use client";

import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useAccount, usePublicClient, useSwitchChain, useWriteContract } from "wagmi";
import { AlertTriangle, ListPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { arcMainnet } from "@/config/chains";
import { identityRegistryAbi } from "@/config/abis";
import { identityRegistryAddress } from "@/config/contracts";
import { DIRECTORY_LISTED_VALUE, DIRECTORY_LISTING_KEY } from "@/lib/agentListing";
import { formatWalletError } from "@/lib/walletErrors";
import type { Agent } from "@/types/agent";

interface RemoveAgentDialogProps {
  agent: Agent | null;
  open: boolean;
  onClose: () => void;
  onRemoved?: () => void;
}

export function DirectoryListingDialog({
  agent,
  open,
  onClose,
  onRemoved,
}: RemoveAgentDialogProps) {
  const { address, chainId } = useAccount();
  const client = usePublicClient({ chainId: arcMainnet.id });
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listing = !agent?.isListedOnZenthra;

  useEffect(() => {
    if (!open || pending) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, pending]);

  async function updateListing() {
    if (!agent || !address || !client) return;
    setPending(true);
    setError(null);
    try {
      if (chainId !== arcMainnet.id) await switchChainAsync({ chainId: arcMainnet.id });
      const hash = await writeContractAsync({
        account: address,
        address: identityRegistryAddress,
        abi: identityRegistryAbi,
        functionName: "setMetadata",
        args: [BigInt(agent.id), DIRECTORY_LISTING_KEY, listing ? DIRECTORY_LISTED_VALUE : "0x00"],
        chainId: arcMainnet.id,
      });
      const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 1 });
      if (receipt.status !== "success") throw new Error("Listing update reverted.");
      const indexed = await fetch("/api/agents/directory", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: String(agent.id), hash: receipt.transactionHash }),
        signal: AbortSignal.timeout(3_000),
      }).then((response) => response.ok).catch(() => false);
      toast.success(indexed ? (listing ? "Agent listed in the directory." : "Agent delisted.")
        : "Listing updated on Arc. The directory may take a few minutes to refresh.");
      onRemoved?.();
      close();
    } catch (cause) {
      setError(formatWalletError(cause, "Could not update the listing. Try again shortly."));
    } finally {
      setPending(false);
    }
  }

  function close() {
    setError(null);
    onClose();
  }

  return (
    <AnimatePresence>
      {open && agent ? (
        <motion.div
          className="fixed inset-0 z-50 flex items-end justify-center p-4 sm:items-center"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
        >
          <button
            type="button"
            aria-label="Close dialog backdrop"
            className="absolute inset-0 bg-charcoal/40 backdrop-blur-[2px]"
            disabled={pending}
            onClick={close}
          />
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="remove-agent-title"
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="relative z-10 w-full max-w-md rounded-2xl border border-border bg-background-warm p-6 shadow-soft-lg"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#f0ebe3] text-headline">
                {listing ? <ListPlus size={18} strokeWidth={1.6} /> : <AlertTriangle size={18} strokeWidth={1.6} />}
              </div>
              <div>
                <h2 id="remove-agent-title" className="font-display text-xl text-headline">
                  {listing ? "List this agent?" : "Delist this agent?"}
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-muted">
                  <span className="font-medium text-foreground">{agent.name}</span> (#{agent.id})
                  {listing ? " will appear in the public directory when your transaction confirms." : " will be removed from the public directory. The identity stays in your wallet."}
                </p>
              </div>
            </div>
            {error ? <p role="alert" className="mt-4 text-sm text-foreground">{error}</p> : null}
            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="ghost" size="md" disabled={pending} onClick={close}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                size="md"
                disabled={!address || !client || pending}
                onClick={() => void updateListing()}
              >
                {pending ? "Confirming…" : listing ? "List agent" : "Delist agent"}
              </Button>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
