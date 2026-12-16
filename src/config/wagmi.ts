"use client";

import { connectorsForWallets } from "@rainbow-me/rainbowkit";
import {
  injectedWallet,
  metaMaskWallet,
  rabbyWallet,
  rainbowWallet,
  walletConnectWallet,
} from "@rainbow-me/rainbowkit/wallets";
import { createConfig, http } from "wagmi";
import { arcMainnet } from "@/config/chains";
import { siteConfig } from "@/config/site";
import { requireWalletConnectProjectId } from "@/config/walletConnect";

const projectId = requireWalletConnectProjectId(process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID);

/**
 * Wallet list without Coinbase Smart Wallet / CDP (avoids optional
 * @x402 peer deps that break Next.js builds).
 */
const connectors = connectorsForWallets(
  [
    {
      groupName: "Popular",
      wallets: [
        metaMaskWallet,
        rainbowWallet,
        rabbyWallet,
        walletConnectWallet,
        injectedWallet,
      ],
    },
  ],
  {
    appName: siteConfig.name,
    appDescription: siteConfig.description,
    appUrl: siteConfig.url,
    appIcon: `${siteConfig.url}/favicon-32.png`,
    projectId,
  }
);

/**
 * wagmi + RainbowKit config — Arc mainnet (chain id 5042).
 * Set NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID in .env.local for WalletConnect.
 */
export const wagmiConfig = createConfig({
  connectors,
  chains: [arcMainnet],
  transports: {
    [arcMainnet.id]: http(arcMainnet.rpcUrls.default.http[0]),
  },
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
