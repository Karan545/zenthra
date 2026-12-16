export const ORIGINAL_JOB_ESCROW = "0x779d75E346A86522A8983d20294Cd7aaf4170060";
export const PRODUCTION_JOB_ESCROW = ORIGINAL_JOB_ESCROW;

export function requireProductionEscrow(value: string | undefined): void {
  if (value?.trim().toLowerCase() !== PRODUCTION_JOB_ESCROW.toLowerCase()) {
    throw new Error("Set NEXT_PUBLIC_ZENTHRA_JOB_ESCROW_ADDRESS to the live Arc Mainnet escrow in DEPLOYMENTS.md.");
  }
}
import { isAddress, maxUint256, parseUnits, zeroAddress } from "viem";


export function validateBiddingRelease(env: Record<string, string | undefined>): void {
  const address = env.NEXT_PUBLIC_ZENTHRA_AUTOBID_ESCROW_ADDRESS?.trim();
  const hash = env.NEXT_PUBLIC_ZENTHRA_AUTOBID_RUNTIME_HASH?.trim();
  const relayer = env.NEXT_PUBLIC_ZENTHRA_AUTOBID_RELAYER?.trim();
  const fee = env.NEXT_PUBLIC_ZENTHRA_AUTOBID_FEE_USDC?.trim();
  const hosted = env.ZENTHRA_POLICY_RELAY_MODE === "hosted";
  if (!address && !hash && !relayer && !fee && !hosted) return;
  const previous = [zeroAddress, ORIGINAL_JOB_ESCROW, "0xCa8e89F098be49a5514B30D7963854aB547062A9"];
  if (!address || !isAddress(address) || previous.some(old => old.toLowerCase() === address.toLowerCase())
    || !hash || !/^0x[0-9a-f]{64}$/i.test(hash) || !relayer || !isAddress(relayer) || relayer.toLowerCase() === zeroAddress
    || !fee || !/^\d{1,59}(?:\.\d{1,18})?$/.test(fee) || parseUnits(fee, 18) > maxUint256) {
    throw Error("Set all four public automatic bidding settings to the verified V2 release or leave them empty.");
  }
  if (hosted && (!/^[1-9]\d*$/.test(env.ZENTHRA_V2_DEPLOY_BLOCK ?? "")
    || !/^0x[0-9a-f]{64}$/i.test(env.ZENTHRA_POLICY_RELAYER_KEY ?? "")
    || ![env.ZENTHRA_RELAY_TX_GAS_USDC, env.ZENTHRA_RELAY_DAILY_GAS_USDC].every(cap =>
      cap && /^\d{1,59}(?:\.\d{1,18})?$/.test(cap) && parseUnits(cap, 18) > BigInt(0)))) {
    throw Error("Hosted bidding needs a dedicated signer, deployment block and positive operator gas limits.");
  }
}
