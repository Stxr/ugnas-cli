import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

export interface HttpRequestOptions {
  method: "GET" | "POST" | "PUT" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  insecure?: boolean;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json<T = unknown>(): T;
}

const dnsCache = new Map<string, { address: string; family: number; expiresAt: number }>();
const dnsInflight = new Map<string, Promise<{ address: string; family: number }>>();
const DNS_CACHE_TTL_MS = 60_000;

function resolveHostIpv4First(hostname: string): Promise<{ address: string; family: number }> {
  const cached = dnsCache.get(hostname);
  if (cached && cached.expiresAt > Date.now()) {
    return Promise.resolve({ address: cached.address, family: cached.family });
  }
  const existing = dnsInflight.get(hostname);
  if (existing) {
    return existing;
  }

  const pending = new Promise<{ address: string; family: number }>((resolve, reject) => {
    dns.lookup(hostname, { family: 4 }, (err, address, family) => {
      if (!err && address) {
        dnsCache.set(hostname, { address, family, expiresAt: Date.now() + DNS_CACHE_TTL_MS });
        resolve({ address, family });
        return;
      }
      dns.lookup(hostname, { family: 0 }, (err2, address2, family2) => {
        if (err2) {
          reject(err2);
          return;
        }
        dnsCache.set(hostname, { address: address2, family: family2, expiresAt: Date.now() + DNS_CACHE_TTL_MS });
        resolve({ address: address2, family: family2 });
      });
    });
  }).finally(() => {
    dnsInflight.delete(hostname);
  });

  dnsInflight.set(hostname, pending);
  return pending;
}

/**
 * Custom IPv4-first DNS lookup with in-flight deduplication and 60s caching
 * so macOS `.local` mDNS hostnames resolve fast and never stall under concurrent requests.
 */
export function lookupIpv4First(
  hostname: string,
  options: dns.LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void,
): void {
  const reply = (address: string, family: number) => {
    if (options.all) {
      callback(null, [{ address, family }]);
    } else {
      callback(null, address, family);
    }
  };

  if (net.isIP(hostname)) {
    reply(hostname, net.isIPv6(hostname) ? 6 : 4);
    return;
  }

  resolveHostIpv4First(hostname)
    .then(({ address, family }) => reply(address, family))
    .catch((err) => callback(err as NodeJS.ErrnoException, "", 0));
}

export function normalizeBaseUrl(rawHost: string): string {
  const trimmed = rawHost.trim().replace(/\/+$/, "");
  if (!trimmed) {
    throw new Error("Host cannot be empty");
  }
  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = new URL(trimmed);
    return `${parsed.protocol}//${parsed.host}`;
  }
  // If no protocol supplied, default :9443 to https, everything else to http (port 9999 if omitted)
  if (trimmed.endsWith(":9443")) {
    return `https://${trimmed}`;
  }
  if (/:(\d+)$/.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return `http://${trimmed}:9999`;
}

export function sendHttpRequest(opts: HttpRequestOptions): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(opts.url);
    const isHttps = parsed.protocol === "https:";
    const transport = isHttps ? https : http;

    const headers: Record<string, string> = {
      Accept: "application/json, text/plain, */*",
      ...(opts.headers ?? {}),
    };

    const bodyBuf = opts.body !== undefined ? Buffer.from(opts.body, "utf8") : undefined;
    if (bodyBuf !== undefined) {
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
        headers["Content-Type"] = "application/json";
      }
      headers["Content-Length"] = String(bodyBuf.byteLength);
    }

    const reqOptions: https.RequestOptions = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: opts.method,
      headers,
      timeout: opts.timeoutMs ?? 15_000,
      lookup: lookupIpv4First as https.RequestOptions["lookup"],
      ...(isHttps ? { rejectUnauthorized: !opts.insecure } : {}),
    };

    const req = transport.request(reqOptions, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          text,
          json<T = unknown>() {
            try {
              return JSON.parse(text) as T;
            } catch (err) {
              throw new Error(
                `Invalid JSON response (HTTP ${res.statusCode ?? 0}): ${text.slice(0, 200)}`,
                { cause: err },
              );
            }
          },
        });
      });
    });

    req.on("timeout", () => {
      req.destroy(new Error(`Request timed out after ${opts.timeoutMs ?? 15_000}ms: ${opts.url}`));
    });
    req.on("error", (err) => reject(err));

    if (bodyBuf !== undefined) {
      req.write(bodyBuf);
    }
    req.end();
  });
}

export function getHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      if (Array.isArray(val)) return val[0];
      return val;
    }
  }
  return undefined;
}
