import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { formatEther, getAddress, isAddress, TransactionReceiptNotFoundError } from "viem";
import { deploymentQuote, policyCreationData, releaseClient, releaseHash, verifyPolicyAddress } from "./check-policy-deployment.mjs";

const address = "127.0.0.1";
const port = 4179;
const origin = `http://${address}:${port}`;
const html = readFileSync(new URL("./escrow-wallet.html", import.meta.url), "utf8");
const script = html.split("<script>")[1].split("</script>")[0].replaceAll("\r\n", "\n");
const scriptHash = createHash("sha256").update(script).digest("base64");
const client = releaseClient();
const server = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'sha256-${scriptHash}'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'`);
  function json(status, body) {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  }
  if (req.method !== "GET" || req.headers.host !== `${address}:${port}` || (req.headers.origin && req.headers.origin !== origin)) return json(403, {});
  try {
    const url = new URL(req.url, origin);
    if (url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(html);
    }
    if (url.pathname === "/quote") {
      const from = url.searchParams.get("from");
      if (!from || !isAddress(from, { strict: false })) return json(400, { message: "Choose a valid wallet address." });
      const quote = await deploymentQuote(client, getAddress(from));
      return json(200, { data: quote.data, hash: releaseHash, estimate: formatEther(quote.estimatedCost),
        balance: formatEther(quote.balance), funded: quote.balance >= quote.estimatedCost });
    }
    if (url.pathname === "/receipt") {
      const hash = url.searchParams.get("hash");
      if (!hash || !/^0x[0-9a-fA-F]{64}$/.test(hash)) return json(400, { message: "Enter a valid deployment transaction." });
      if (await client.getChainId() !== 5042) throw Error("Wrong network.");
      const receipt = await client.getTransactionReceipt({ hash });
      if (receipt.status === "reverted") return json(422, { message: "Arc reports that this deployment reverted." });
      if (receipt.to || !receipt.contractAddress) return json(422, { message: "This transaction did not create a contract." });
      const tx = await client.getTransaction({ hash });
      if (tx.input !== policyCreationData() || tx.value !== 0n) return json(422, { message: "This transaction did not deploy the tested escrow." });
      await verifyPolicyAddress(client, receipt.contractAddress, receipt.blockNumber);
      return json(200, { address: receipt.contractAddress, transaction: hash, block: String(receipt.blockNumber), runtimeHash: releaseHash });
    }
    return json(404, {});
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) return json(202, { message: "Waiting for Arc confirmation…" });
    return json(503, { message: "Could not verify this request against Arc. Retry when the network is available." });
  }
});
server.on("error", err => { console.error(err.code === "EADDRINUSE" ? "The local wallet page is already using port 4179." : "The local wallet page could not start."); process.exitCode = 1; });
server.listen(port, address, () => console.log(`Zenthra wallet confirmation: ${origin}/`));
