import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { keccak256 } from "viem";

const contracts = existsSync(new URL("../contracts/foundry.toml", import.meta.url)) ? "../contracts/" : "../../contracts/";
const artifact = JSON.parse(readFileSync(new URL(contracts + "out/ChainScoutAccount.sol/ChainScoutAccount.json", import.meta.url)));
const output = new URL("../src/lib/chainscout/account-build.json", import.meta.url);
const contents = JSON.stringify({ bytecode: artifact.bytecode.object, runtimeHash: keccak256(artifact.deployedBytecode.object) }, null, 2) + "\n";
if (process.argv.includes("--check")) {
  if (readFileSync(output, "utf8").replaceAll("\r\n", "\n") !== contents) throw Error("Rebuild the ChainScout account artifact.");
} else {
  writeFileSync(output, contents);
}
