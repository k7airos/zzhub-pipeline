import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

export interface LookupAddress {
  address: string;
  family: number;
}

export interface SsrfGuardOptions {
  allowPrivate?: boolean;
  lookupImpl?: (hostname: string) => Promise<LookupAddress[]>;
}

export interface FetchBoundedOptions extends SsrfGuardOptions {
  maxBytes: number;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  headers?: Record<string, string>;
}

export interface BoundedFetchResult {
  bytes: Uint8Array;
  contentType: string;
  status: number;
  headers: Headers;
}

function allowPrivateByEnv(): boolean {
  return process.env.ZZHUB_ALLOW_PRIVATE_IMAGE_URLS === "1";
}

function parseIpv4(address: string): [number, number, number, number] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums as [number, number, number, number];
}

export function isBlockedIpv4(address: string): boolean {
  const octets = parseIpv4(address);
  if (!octets) return true;
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a >= 224) return true; // 224.0.0.0/4 multicast, 240.0.0.0/4 reserved
  return false;
}

function parseIpv6Groups(raw: string): number[] | null {
  const noZone = raw.split("%", 1)[0]!.toLowerCase();
  const doubleColonParts = noZone.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!;
      if (token.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const ipv4 = parseIpv4(token);
        if (!ipv4) return null;
        groups.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        groups.push(Number.parseInt(token, 16));
      }
    }
    return groups;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(doubleColonParts[0]!);
  const right = parseSide(doubleColonParts[1]!);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isBlockedIpv6(address: string): boolean {
  const groups = parseIpv6Groups(address);
  if (!groups) return true;
  const allZeroPrefix = groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0;
  // Unspecified (::), loopback (::1), IPv4-compatible (::/96)
  if (allZeroPrefix && groups[5] === 0) return true;
  // IPv4-mapped IPv6 (::ffff:0:0/96)
  if (allZeroPrefix && groups[5] === 0xffff) return true;
  // ULA (fc00::/7)
  if ((groups[0]! & 0xfe00) === 0xfc00) return true;
  // Link-local (fe80::/10)
  if ((groups[0]! & 0xffc0) === 0xfe80) return true;
  // Multicast (ff00::/8)
  if ((groups[0]! & 0xff00) === 0xff00) return true;
  return false;
}

export function isBlockedIp(address: string): boolean {
  const cleaned = address.trim().replace(/^\[|\]$/g, "");
  const version = isIP(cleaned.split("%", 1)[0]!);
  if (version === 4) return isBlockedIpv4(cleaned);
  if (version === 6) return isBlockedIpv6(cleaned);
  return true;
}

function defaultLookup(hostname: string): Promise<LookupAddress[]> {
  return dnsLookup(hostname, { all: true, verbatim: true });
}

export async function assertSafeRemoteUrl(
  rawUrl: string,
  options: SsrfGuardOptions = {},
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid remote URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported remote URL protocol: ${parsed.protocol}`);
  }

  const hostname = parsed.hostname.trim().toLowerCase();
  if (!hostname) {
    throw new Error("Remote URL missing hostname");
  }

  const allowPrivate = options.allowPrivate === true || allowPrivateByEnv();
  if (allowPrivate) {
    return parsed;
  }

  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new Error(`Blocked private/loopback remote host: ${hostname}`);
  }

  const bareHost = hostname.replace(/^\[|\]$/g, "");
  const ipVersion = isIP(bareHost.split("%", 1)[0]!);
  if (ipVersion !== 0) {
    if (isBlockedIp(bareHost)) {
      throw new Error(`Blocked private/reserved IP address: ${bareHost}`);
    }
    return parsed;
  }

  const lookup = options.lookupImpl ?? defaultLookup;
  const resolved = await lookup(bareHost);
  if (!resolved || resolved.length === 0) {
    throw new Error(`DNS resolution returned no addresses for host: ${bareHost}`);
  }
  for (const entry of resolved) {
    if (isBlockedIp(entry.address)) {
      throw new Error(`Blocked private/reserved IP address (${entry.address}) for host: ${bareHost}`);
    }
  }

  return parsed;
}

export async function readStreamWithLimit(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  const contentLength = Number.parseInt(response.headers.get("content-length") || "", 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error(`Response exceeds ${maxBytes} byte limit`);
  }
  if (!response.body) {
    return new Uint8Array(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`Response exceeds ${maxBytes} byte limit`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const result = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

export async function fetchBoundedWithSsrfGuard(
  rawUrl: string,
  options: FetchBoundedOptions,
): Promise<BoundedFetchResult> {
  const safeUrl = await assertSafeRemoteUrl(rawUrl, {
    allowPrivate: options.allowPrivate,
    lookupImpl: options.lookupImpl,
  });

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const response = await fetchImpl(safeUrl.href, {
      redirect: "error",
      signal: controller.signal,
      ...(options.headers ? { headers: options.headers } : {}),
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error(`Redirects are not allowed (HTTP ${response.status})`);
    }
    if (!response.ok) {
      throw new Error(`Failed to fetch remote resource: HTTP ${response.status}`);
    }
    const bytes = await readStreamWithLimit(response, options.maxBytes);
    const contentType = (response.headers.get("content-type") || "")
      .split(";", 1)[0]
      ?.trim()
      .toLowerCase() ?? "";
    return {
      bytes,
      contentType,
      status: response.status,
      headers: response.headers,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}
