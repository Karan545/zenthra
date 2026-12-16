import assert from "node:assert/strict";
import test from "node:test";

test("the installed wallet provider and Reown message schemas load for Arc", async () => {
  const { EthereumProvider } = await import("@walletconnect/ethereum-provider");
  assert.equal(typeof EthereumProvider.init, "function");
  const { W3mFrameConstants, W3mFrameSchema } = await import("@reown/appkit-wallet");
  const network = { type: W3mFrameConstants.APP_SWITCH_NETWORK, payload: { chainId: 5042 } };
  assert.equal(W3mFrameSchema.appEvent.parse(network).payload.chainId, 5042);
  assert.equal(W3mFrameSchema.appEvent.safeParse({ ...network, payload: {} }).success, false);
  const theme = { type: W3mFrameConstants.APP_SYNC_THEME, payload: { themeVariables: { size: 12 } } };
  assert.equal(W3mFrameSchema.appEvent.parse(theme).payload.themeVariables.size, 12);
});

test("the wallet QR renderer can encode a WalletConnect pairing URI", async () => {
  const encoder = new URL("QrCode.js", import.meta.resolve("cuer"));
  const { create } = await import(encoder);
  const uri = `wc:${"a".repeat(64)}@2?relay-protocol=irn&symKey=${"b".repeat(64)}`;

  const code = create(uri);

  assert.equal(code.value, uri);
  assert.ok(code.edgeLength >= 21);
  assert.equal(code.grid.length, code.edgeLength);
  assert.equal(code.grid[0].length, code.edgeLength);
});
