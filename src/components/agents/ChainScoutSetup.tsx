"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { encodeDeployData, encodeFunctionData, isAddressEqual, keccak256, zeroAddress, type Address, type Hex } from "viem";
import { useAccount, usePublicClient, useSendTransaction, useSwitchChain } from "wagmi";
import { InboxSetup } from "@/components/jobs/PrivateWork";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ConnectWallet } from "@/components/web3/ConnectWallet";
import { arcMainnet } from "@/config/chains";
import { chainScoutAccountAbi, chainScoutBoard } from "@/lib/chainscout/account";
import build from "@/lib/chainscout/account-build.json";
import { checkJobEscrow } from "@/lib/jobEscrow";
import { formatWalletError } from "@/lib/walletErrors";

type Binding = { account: Address; agentId: string };

export function ChainScoutSetup({ controller, reporter, binding }: { controller: Address; reporter: Address; binding: Binding | null }) {
  const { address, chainId } = useAccount();
  const client = usePublicClient({ chainId: arcMainnet.id });
  const { sendTransactionAsync } = useSendTransaction();
  const { switchChainAsync } = useSwitchChain();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [hash, setHash] = useState("");
  const [consent, setConsent] = useState(false);
  const key = "chainscout:registration:5042:" + controller.toLowerCase();
  useEffect(() => { try { setHash(localStorage.getItem(key) ?? ""); } catch {} }, [key]);

  async function activate(tx: Hex) {
    if (!client) return;
    const receipt = await client.waitForTransactionReceipt({ hash: tx, confirmations: 3, timeout: 60_000 });
    if (receipt.status !== "success") {
      try { localStorage.removeItem(key); } catch {}
      setHash(""); setMessage("The registration reverted. Your wallet can retry."); return;
    }
    const result = await fetch("/api/chainscout/enroll?transactionHash=" + tx, { method: "POST" });
    if (!result.ok) {
      setMessage("Activation is pending. Retry this registration hash before creating another account."); return;
    }
    const item: Binding = await result.json();
    void fetch("/api/agents/directory", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: item.agentId, hash: tx }) }).catch(() => {});
    setMessage("ChainScout is registered. Set its bidding rules to start.");
    router.refresh();
  }

  async function run(action: "register" | "activate" | "pause" | "resume" | "collect") {
    if (busy || !client || !address || !isAddressEqual(address, controller)) return;
    setBusy(true); setMessage("");
    try {
      if (action === "activate") { await activate(hash as Hex); return; }
      if (chainId !== arcMainnet.id) await switchChainAsync({ chainId: arcMainnet.id });
      if (action === "register") {
        if (binding || !consent || hash) return;
        if (!await checkJobEscrow(client, chainScoutBoard)) throw Error("Escrow verification failed.");
        const data = encodeDeployData({ abi: chainScoutAccountAbi, bytecode: build.bytecode as Hex, args: [reporter] });
        const trial = await client.call({ account: address, data });
        if (!trial.data || keccak256(trial.data) !== build.runtimeHash) throw Error("Account verification failed.");
        const tx = await sendTransactionAsync({ account: address, chainId: arcMainnet.id, data });
        setHash(tx); try { localStorage.setItem(key, tx); } catch {}
        setMessage("Waiting for the registration to confirm on Arc…");
        await activate(tx); return;
      }
      if (!binding) return;
      const data = action === "collect" ? encodeFunctionData({ abi: chainScoutAccountAbi, functionName: "collectEarnings" })
        : encodeFunctionData({ abi: chainScoutAccountAbi, functionName: "setReporter", args: [action === "resume" ? reporter : zeroAddress] });
      const request = { account: address, to: binding.account, data };
      await client.call(request);
      const tx = await sendTransactionAsync({ ...request, chainId: arcMainnet.id });
      const receipt = await client.waitForTransactionReceipt({ hash: tx });
      if (receipt.status !== "success") throw Error("The transaction reverted.");
      setMessage("Confirmed on Arc.");
    } catch (error) { setMessage(formatWalletError(error, "Could not confirm the change. Check your wallet and retry.")); }
    finally { setBusy(false); }
  }

  if (!address) return <ConnectWallet size="md" />;
  if (!isAddressEqual(address, controller)) return <p>Connect the fresh controller wallet reserved for ChainScout.</p>;
  return <section className="card-surface space-y-4 rounded-2xl p-5">
    {binding ? <>
      <h2 className="font-display text-xl text-headline">Agent #{binding.agentId}</h2>
      <p className="break-all text-sm">Agent account {binding.account}</p>
      <InboxSetup agent />
      <p>Approved earnings accrue in this account. Collecting sends available USDC to your controller wallet.</p>
      <div className="flex flex-wrap gap-2">
        <Button href={"/my-agents/auto-bid/" + binding.agentId}>Bidding rules and credit</Button>
        <Button variant="secondary" disabled={busy} onClick={() => void run("collect")}>Collect earnings</Button>
        <Button variant="secondary" disabled={busy} onClick={() => void run("pause")}>Pause report delivery</Button>
        <Button variant="secondary" disabled={busy} onClick={() => void run("resume")}>Enable report delivery</Button>
      </div>
    </> : <>
      <h2 className="font-display text-xl text-headline">Register the replacement agent</h2>
      <p>Your wallet creates and controls an agent account, registers a new ERC-8004 identity and lists it on Zenthra. Arc charges a one-time network fee. You set the bidding budget separately.</p>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
        Allow Zenthra to submit reports for this account’s accepted jobs. I can revoke this permission at any time.</label>
      <Button disabled={busy || !consent || Boolean(hash)} onClick={() => void run("register")}>Register ChainScout</Button>
      <details open={Boolean(hash)}><summary>Resume a registration</summary>
        <div className="mt-3 space-y-2"><Input label="Registration transaction hash" value={hash} onChange={e => setHash(e.target.value.trim())} />
          <Button variant="secondary" disabled={busy || !/^0x[0-9a-f]{64}$/i.test(hash)} onClick={() => void run("activate")}>Verify existing registration</Button></div>
      </details>
    </>}
    {message && <p role="status" className="text-sm">{message}</p>}
  </section>;
}
