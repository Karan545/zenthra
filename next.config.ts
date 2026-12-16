import path from "node:path";
import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { requireProductionEscrow, validateBiddingRelease } from "./src/config/productionDeployment";
import { requireWalletConnectProjectId } from "./src/config/walletConnect";
import { isRedisConfigured } from "./src/lib/redis";

const asyncStorageStub = path.join(
  process.cwd(),
  "src/stubs/async-storage.js"
);

const dev = process.env.NODE_ENV !== "production";
const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  // App Router hydration uses inline scripts. No external script providers.
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' https: data: blob:",
  "frame-src https://*.walletconnect.com https://*.walletconnect.org https://*.reown.com",
  // Agent metadata can live on arbitrary HTTPS hosts. Only wallet relay hosts
  // are allowed to open WebSockets in production.
  "connect-src 'self' https: wss://*.walletconnect.com wss://*.walletconnect.org wss://*.reown.com"
    + (dev ? " http: ws:" : ""),
  "worker-src 'self' blob:",
  ...(dev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const nextConfig: NextConfig = {
  outputFileTracingRoot: process.cwd(),
  poweredByHeader: false,
  transpilePackages: ["@rainbow-me/rainbowkit"],
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: contentSecurityPolicy },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ...(dev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]),
      ],
    }, {
      source: "/jobs/:path+",
      headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }],
    }];
  },
  webpack: (config) => {
    config.externals.push("pino-pretty", "lokijs", "encoding");
    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      net: false,
      tls: false,
    };
    config.resolve.alias = {
      ...config.resolve.alias,
      "@react-native-async-storage/async-storage": asyncStorageStub,
    };
    return config;
  },
};

export default function getNextConfig(phase: string): NextConfig {
  if (phase === PHASE_PRODUCTION_BUILD) {
    requireWalletConnectProjectId(process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID);
    validateBiddingRelease(process.env);
    if (process.env.VERCEL_ENV === "production") {
      requireProductionEscrow(process.env.NEXT_PUBLIC_ZENTHRA_JOB_ESCROW_ADDRESS);
    }
    if (!isRedisConfigured()) {
      throw new Error("Set an Upstash Redis or KV REST URL and token before building.");
    }
    if (!process.env.CRON_SECRET?.trim()) {
      throw new Error("Set CRON_SECRET before building.");
    }
  }
  return nextConfig;
}
