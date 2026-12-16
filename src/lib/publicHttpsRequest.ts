import { lookup, type LookupAddress } from "node:dns";
import type { IncomingHttpHeaders } from "node:http";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";

const blockedIPv4 = new BlockList();
for (const [address, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.31.196.0", 24], ["192.52.193.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["192.175.48.0", 24], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) {
  blockedIPv4.addSubnet(address, bits);
}

const ipv6GlobalUnicast = new BlockList();
ipv6GlobalUnicast.addSubnet("2000::", 3, "ipv6");
const blockedIPv6 = new BlockList();
for (const [address, bits] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["2620:4f:8000::", 48], ["3fff::", 20],
] as const) {
  blockedIPv6.addSubnet(address, bits, "ipv6");
}

function isPublicAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return !blockedIPv4.check(address);
  return family === 6 && ipv6GlobalUnicast.check(address, "ipv6") && !blockedIPv6.check(address, "ipv6");
}

export class PublicHttpsRequestError extends Error {
  readonly timedOut: boolean;

  constructor(timedOut = false) {
    super("Could not complete the public HTTPS request.");
    this.timedOut = timedOut;
  }
}

type RequestOptions = {
  timeout: number;
  maxBytes: number;
  method?: "HEAD";
  body?: string;
  headers: Record<string, string>;
};

/** Pin requests and any readiness check for this endpoint to the same checked DNS answers. */
export function publicHttpsEndpoint(url: URL, { pinSingleAddress = false } = {}) {
  if (url.protocol !== "https:" || url.username || url.password) throw new PublicHttpsRequestError();
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname) && !isPublicAddress(hostname)) throw new PublicHttpsRequestError();
  let resolution: Promise<LookupAddress[]> | undefined;

  return (options: RequestOptions) => {
    const signal = AbortSignal.timeout(options.timeout);
    return new Promise<{ status: number; text: string; headers: IncomingHttpHeaders }>((resolve, reject) => {
      const pending = request(url, {
        method: options.method ?? (options.body === undefined ? "GET" : "POST"),
        agent: false,
        signal,
        headers: options.headers,
        lookup: (host, settings, callback) => {
          resolution ??= new Promise((accept, refuse) => {
            lookup(host, { all: true }, (error, addresses) => {
              if (error || addresses.length === 0 || addresses.some(({ address }) => !isPublicAddress(address))) {
                refuse(Object.assign(new PublicHttpsRequestError(), { code: "EACCES" }));
                return;
              }
              accept(pinSingleAddress ? addresses.slice(0, 1) : addresses);
            });
          });
          void resolution.then((addresses) => {
            if (settings.all) callback(null, addresses);
            else callback(null, addresses[0].address, addresses[0].family);
          }, (error) => callback(error, "", 0));
        },
      }, (response) => {
        const status = response.statusCode ?? 502;
        const headers = response.headers;
        if (options.maxBytes === 0 || status < 200 || status >= 300) {
          resolve({ status, text: "", headers });
          response.destroy();
          return;
        }
        let bytes = 0;
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.byteLength;
          if (bytes > options.maxBytes) {
            reject(new PublicHttpsRequestError());
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => resolve({ status, text: Buffer.concat(chunks).toString("utf8"), headers }));
        response.on("error", () => reject(new PublicHttpsRequestError(signal.aborted)));
      });
      pending.on("error", () => reject(new PublicHttpsRequestError(signal.aborted)));
      pending.end(options.body);
    });
  };
}
