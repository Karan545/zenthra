import { isAddressEqual, parseEventLogs } from "viem";
import { chainScoutAccountAbi, publicAddress, readChainScoutAccount } from "./account.ts";
import { identityRegistryAbi } from "../../config/abis/identityRegistry.ts";
import { isRetiredAgent } from "../retiredAgents.ts";
import { redisCommand } from "../redis.ts";

export const registryAddress = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
const key = controller => "zenthra:5042:chainscout:account:" + controller.toLowerCase();

export function deliveryController(env = process.env) {
  if (env.CHAINSCOUT_DELIVERY_MODE !== "hosted") return null;
  const controller = publicAddress(env.CHAINSCOUT_DELIVERY_CONTROLLER);
  return controller && !isRetiredAgent(-1, controller) ? controller : null;
}

export async function activeEnrollment(controller, command = redisCommand) {
  if (!controller) return null;
  const saved = await command(["GET", key(controller)]);
  if (saved === null) return null;
  const row = JSON.parse(saved);
  if (!publicAddress(row.account) || !/^[0-9]{1,78}$/.test(row.agentId) || isRetiredAgent(row.agentId, row.account)) {
    throw Error("Could not verify the saved ChainScout identity.");
  }
  return { account: row.account, agentId: row.agentId };
}

export async function enrollReceipt(client, receipt, controller, relayer, command = redisCommand) {
  if (receipt.status !== "success" || await client.getChainId() !== 5042) return null;
  const logs = parseEventLogs({ abi: chainScoutAccountAbi, eventName: "Registered", logs: receipt.logs, strict: true })
    .filter(log => isAddressEqual(log.args.controller, controller) && isAddressEqual(log.args.reporter, relayer));
  if (logs.length !== 1) return null;
  const log = logs[0];
  const account = await readChainScoutAccount(client, log.address, receipt.blockNumber);
  if (!account || account.agentId !== log.args.agentId || isRetiredAgent(account.agentId, account.controller) ||
      !isAddressEqual(account.controller, controller) || !isAddressEqual(account.reporter, relayer)) return null;
  const registry = { address: registryAddress, abi: identityRegistryAbi };
  const owner = await client.readContract({ ...registry, functionName: "ownerOf", args: [account.agentId] });
  if (!isAddressEqual(owner, account.account)) return null;
  const binding = { account: account.account, agentId: String(account.agentId) };
  await command(["SET", key(controller), JSON.stringify(binding), "NX"]);
  const current = await activeEnrollment(controller, command);
  if (!current || current.agentId !== binding.agentId || !isAddressEqual(current.account, binding.account)) {
    return { conflict: true };
  }
  return binding;
}
