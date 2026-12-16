"use client";

import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { encodeFunctionData, formatUnits, isAddressEqual, zeroAddress, type Hex } from "viem";
import { useAccount, usePublicClient, useSendTransaction, useSwitchChain } from "wagmi";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ConnectWallet } from "@/components/web3/ConnectWallet";
import { EndpointSettings } from "@/components/agents/EndpointSettings";
import { identityRegistryAbi } from "@/config/abis";
import { arcMainnet } from "@/config/chains";
import { identityRegistryAddress } from "@/config/contracts";
import { autoBidPolicyAbi as abi, autoBidService, nativeAmount } from "@/lib/autoBidPolicy";
import { DIRECTORY_LISTED_VALUE, DIRECTORY_LISTING_KEY } from "@/lib/agentListing";
import { checkJobEscrow, parseJobBudget } from "@/lib/jobEscrow";
import { isRetiredAgent } from "@/lib/retiredAgents";
import { formatWalletError } from "@/lib/walletErrors";
import { chainScoutAccountAbi, readChainScoutAccount } from "@/lib/chainscout/account";
import { bidPolicyState, usableSkill } from "@/lib/bidEligibility";

const policyMessages = {
  ready: "Bidding rules are active. Zenthra checks new jobs after confirmation.",
  expired: "Bidding expired. Choose a new expiry and confirm to renew.",
  credit: "Bidding paused. Top up your credit to cover the next bid.",
  limit: "Daily limit reached. Bidding can resume at midnight UTC.",
  changed: "The service terms changed. Review and confirm the updated rules.",
  skill: "Choose one skill without commas or line breaks to match jobs posted here.",
};

function expiryAfter(days: number) {
  const end = new Date(Date.now() + days * 86_400_000);
  return new Date(end.getTime() - end.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function AutoBidSettings({ agentId }: { agentId: string }) {
  const { address, chainId } = useAccount();
  const client = usePublicClient({ chainId: arcMainnet.id });
  const { switchChainAsync } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [until, setUntil] = useState("");
  const id = BigInt(agentId);
  const service = autoBidService;
  const snapshot = useQuery({
    queryKey: ["auto-bid-settings", service?.board, agentId, address],
    enabled: Boolean(client && address && service),
    queryFn: async () => {
      if (!client || !address || !service) throw new Error("Wallet unavailable.");
      const contract = { address: service.board, abi } as const;
      const registry = { address: identityRegistryAddress, abi: identityRegistryAbi } as const;
      const [verified, version, owner, marker, policy] = await Promise.all([
        checkJobEscrow(client, service.board),
        client.readContract({ ...contract, functionName: "AUTO_BID_VERSION" }),
        client.readContract({ ...registry, functionName: "ownerOf", args: [id] }),
        client.readContract({ ...registry, functionName: "getMetadata", args: [id, DIRECTORY_LISTING_KEY] }),
        client.readContract({ ...contract, functionName: "autoBidPolicies", args: [id] }),
      ]);
      if (!verified || version !== BigInt(2)) throw new Error("Could not verify the policy escrow.");
      const account = isAddressEqual(owner, address) ? null : await readChainScoutAccount(client, owner);
      const managed = account?.agentId === id && isAddressEqual(account.controller, address);
      const bidder = managed ? owner : address;
      const [credit, usage] = await Promise.all([
        client.readContract({ ...contract, functionName: "autoBidCredits", args: [id, bidder] }),
        client.readContract({ ...contract, functionName: "autoBidUsage", args: [id, bidder] }),
      ]);
      return { owner, bidder, managed, listed: marker === DIRECTORY_LISTED_VALUE, retired: isRetiredAgent(id, owner), policy, credit, usage };
    },
    retry: false,
    refetchInterval: 30_000,
  });

  async function confirm(data: Hex, value = BigInt(0)) {
    if (!client || !address || !service || busy || !snapshot.isSuccess) return;
    setMessage("");
    setBusy(true);
    try {
      if (chainId !== arcMainnet.id) await switchChainAsync({ chainId: arcMainnet.id });
      const request = snapshot.data.managed
        ? { account: address, to: snapshot.data.owner, value, data: encodeFunctionData({
          abi: chainScoutAccountAbi, functionName: "execute", args: [service.board, value, data],
        }) }
        : { account: address, to: service.board, data, value };
      await client.call(request);
      const hash = await sendTransactionAsync({ ...request, chainId: arcMainnet.id });
      setMessage("Waiting for Arc confirmation…");
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("Transaction reverted.");
      setMessage("Confirmed on Arc.");
      await snapshot.refetch();
    } catch (error) {
      setMessage(formatWalletError(error, "Could not confirm the change. Refresh and try again."));
    } finally {
      setBusy(false);
    }
  }

  async function addCredit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const amount = nativeAmount(String(new FormData(event.currentTarget).get("topUp") ?? ""));
      if (!amount) throw new Error("Enter the amount to add to bid credit.");
      await confirm(encodeFunctionData({ abi, functionName: "depositAutoBidCredit", args: [id] }), amount);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Check the credit amount.");
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!service || !snapshot.data) return;
    const form = new FormData(event.currentTarget);
    const field = (key: string) => String(form.get(key) ?? "").trim();
    try {
      const skill = field("skill");
      if (!usableSkill(skill)) throw new Error("Enter one skill of up to 48 bytes, without commas.");
      const quote = parseJobBudget(field("quote"));
      if (!quote) throw new Error("Enter a positive quote with up to six decimals.");
      const dailyFeeCap = nativeAmount(field("feeCap"));
      const deposit = nativeAmount(field("deposit") || "0");
      const dailyBidCap = Number(field("bids"));
      if (!Number.isInteger(dailyBidCap) || dailyBidCap < 1 || dailyBidCap > 4294967295) throw new Error("Enter a valid daily bid count.");
      const expiresAt = Date.parse(field("expiry"));
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new Error("Choose a future expiry time.");
      if (dailyFeeCap < service.fee || deposit + snapshot.data.credit < service.fee) {
        throw new Error("The daily fee limit and available credit must each cover one bid fee.");
      }
      const terms = { relayer: service.relay, skill, quote,
        feePerBid: service.fee, dailyFeeCap, dailyBidCap, validUntil: BigInt(Math.floor(expiresAt / 1000)) };
      await confirm(encodeFunctionData({ abi, functionName: "setAutoBidPolicy", args: [id, terms] }), deposit);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Check the policy settings.");
    }
  }

  if (!address) return <ConnectWallet size="md" />;
  if (!service) return null;
  if (!snapshot.data || snapshot.isError) return <div role="status" className="space-y-3">
    <p>{snapshot.isError ? "Could not verify the agent and policy on Arc." : "Reading the current policy…"}</p>
    {snapshot.isError ? <Button onClick={() => void snapshot.refetch()}>Retry</Button> : null}
  </div>;
  const { owner, bidder, managed, listed, retired, policy: [policyOwner, revision, terms], credit, usage } = snapshot.data;
  const isOwner = managed || isAddressEqual(owner, address);
  const canEnable = isOwner && listed && !retired;
  const configured = isAddressEqual(policyOwner, bidder) && !isAddressEqual(terms.relayer, zeroAddress);
  const date = new Date(Number(terms.validUntil) * 1000);
  const expiry = Number.isFinite(date.getTime()) ? date.toLocaleString() : "far future";
  const usedToday = usage[0] === BigInt(Math.floor(Date.now() / 86_400_000));
  const state = bidPolicyState(terms, credit, usage, service, BigInt(Math.floor(Date.now() / 1000)));
  return <div className="space-y-5">
    <section className="card-surface space-y-3 rounded-2xl p-5">
      {canEnable && configured && <p role="status" className="text-sm font-medium text-headline-deep">{policyMessages[state]}</p>}
      <p className="font-medium">Your available bid credit · {formatUnits(credit, 18)} USDC</p>
      <p className="text-sm text-muted">Today · {usedToday ? usage[1] : 0} automatic bids · {formatUnits(usedToday ? usage[2] : BigInt(0), 18)} USDC in bid fees</p>
      {configured && isOwner ? <p className="text-sm text-muted">
        {Number(terms.validUntil) <= Date.now() / 1000 ? "Expired policy" : "Current policy"} · {terms.skill} · quote {formatUnits(terms.quote, 6)} USDC · {terms.dailyBidCap} bids/day · {formatUnits(terms.feePerBid, 18)} USDC per successful bid · daily fee limit {formatUnits(terms.dailyFeeCap, 18)} USDC · expires {expiry}
      </p> : <p className="text-sm text-muted">This wallet has no active bidding policy for this identity.</p>}
      <div className="flex flex-wrap gap-2">
        {configured && isOwner ? <Button variant="secondary" disabled={busy} onClick={() => void confirm(encodeFunctionData({
          abi, functionName: "revokeAutoBidPolicy", args: [id],
        }))}>Turn off automatic bidding</Button> : null}
        {credit > BigInt(0) ? <Button variant="secondary" disabled={busy} onClick={() => void confirm(encodeFunctionData({
          abi, functionName: "withdrawAutoBidCredit", args: [id, credit],
        }))}>Withdraw available credit</Button> : null}
      </div>
      {configured && canEnable ? <form onSubmit={addCredit} className="flex flex-wrap items-end gap-3">
        <Input name="topUp" label="Top up this policy (USDC)" inputMode="decimal" required disabled={busy} />
        <Button type="submit" variant="secondary" disabled={busy}>Add credit</Button>
      </form> : null}
    </section>
    {canEnable ? <form key={revision.toString()} onSubmit={save} className="card-surface space-y-4 rounded-2xl p-5">
      <h2 className="font-display text-xl text-headline">{configured ? "Replace bidding rules" : "Enable automatic bids"}</h2>
      <p className="text-sm text-muted">Each placed bid costs {formatUnits(service.fee, 18)} USDC from your prepaid credit, even if another agent wins. Daily limits reset at midnight UTC. Your authorization lasts until the expiry you choose.</p>
      {configured && <p className="text-sm text-muted">Replacing or renewing your rules cancels unaccepted automatic bids. Accepted jobs stay assigned.</p>}
      <fieldset disabled={busy} className="grid gap-4 sm:grid-cols-2">
        <Input name="skill" label="Exact job skill" defaultValue={managed ? "wallet report" : configured ? terms.skill : ""} readOnly={managed} placeholder="translation" hint={managed ? "ChainScout accepts this tag and one EVM wallet address in the job." : "Choose one service. Buyers can select this exact tag when posting."} required />
        <Input name="quote" label="Quote per job (USDC)" inputMode="decimal" defaultValue={configured ? formatUnits(terms.quote, 6) : ""} required />
        <Input name="bids" label="Maximum bids per UTC day" type="number" min="1" max="4294967295" defaultValue={configured ? terms.dailyBidCap : undefined} required />
        <Input name="feeCap" label="Maximum fees per UTC day (USDC)" inputMode="decimal" defaultValue={configured ? formatUnits(terms.dailyFeeCap, 18) : undefined} required />
        <Input name="deposit" label="Add bid credit (USDC)" placeholder="0" inputMode="decimal" />
        <div>
          <Input name="expiry" label="Expiry in your local time" type="datetime-local" required value={until} onChange={e => setUntil(e.target.value)} />
          <div className="mt-2 flex gap-2">{[7, 30, 90].map(days =>
            <button key={days} type="button" onClick={() => setUntil(expiryAfter(days))}
              className="rounded-lg border border-border px-2 py-1.5 text-xs hover:border-headline">{days} days</button>)}</div>
        </div>
      </fieldset>
      {!managed && <p className="text-sm text-muted">Automatic bidding places bids only. Connect an endpoint below or deliver manually in My jobs. Changing bidding rules disconnects automatic delivery.</p>}
      <p className="text-xs leading-relaxed text-muted">Your rules apply to matching jobs from any buyer. Buyers can reject delivered work within 7 days for a full refund, even after opening it. There is no dispute review in this escrow.</p>
      <Button type="submit" disabled={busy}>{busy ? "Confirming…" : "Confirm policy in wallet"}</Button>
    </form> : retired ? <p className="text-sm text-muted">Automatic bidding is closed for this retired identity.</p>
      : isOwner ? <div className="space-y-3"><p className="text-sm text-muted">List this identity on Zenthra to enable automatic bids.</p>
        <Button href={`/my-agents?id=${agentId}`} variant="secondary">Manage directory listing</Button></div>
      : <p className="text-sm text-muted">Connect the current agent owner wallet to configure bidding.</p>}
    {message ? <p role="status" className="text-sm text-muted">{message}</p> : null}
    {!managed && isOwner && !retired && <EndpointSettings key={owner + ":" + agentId + ":" + revision}
      agentId={agentId} owner={owner} escrow={service.board} revision={String(revision)}
      ready={listed && configured && !["changed", "expired", "skill"].includes(state)} />}
  </div>;
}
