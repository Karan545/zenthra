// Construct the same message locally and on the server. Never sign arbitrary API text.
export function connectionMessage(props: {
  agentId: string; owner: string; escrow: string; revision: string; url: string | null; expires: number; nonce: string;
}) {
  const { agentId, owner, escrow, revision, url, expires, nonce } = props;
  return [
    url ? "Authorize connection test and automatic encrypted delivery on zenthra.xyz" : "Disconnect automatic delivery on zenthra.xyz",
    "Arc Mainnet (5042)", "Agent ID: " + agentId, "Owner: " + owner.toLowerCase(), "Escrow: " + escrow.toLowerCase(),
    "Bidding rules: " + revision, ...(url ? ["Endpoint: " + url,
      "Run future accepted automatic bids under these rules. My endpoint signs submissions and pays gas."] : []),
    "Request expires: " + new Date(expires).toISOString(), "Nonce: " + nonce,
  ].join("\n");
}
