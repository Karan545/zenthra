import { fallback, http } from "viem";
import { arcMainnet } from "../config/chains.ts";

export function arcRpcTransport(url, options) {
  const primary = http(url, options);
  return url === arcMainnet.rpcUrls.default.http[0]
    ? fallback([primary, http("https://arc.gateway.tenderly.co", options)], { retryCount: 0 })
    : primary;
}

/** @returns {number | undefined} */
export function providerErrorCode(error) {
  const cause = typeof error?.walk === "function"
    ? error.walk(item => Number.isInteger(item.status) || Number.isInteger(item.code))
    : error;
  if (Number.isInteger(cause?.status)) return cause.status;
  if (Number.isInteger(cause?.code)) return cause.code;
}
