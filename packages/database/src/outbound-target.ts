import { lookup as dnsLookupDefault, type LookupAddress } from "node:dns";
import { lookup as dnsLookupPromise } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";

/**
 * Operator-configured policy governing outbound HTTP/SSE and database host targets.
 * End-user runtime commands (`config.save`, `mcp.config.save`, etc.) must never
 * construct or mutate this policy.
 */
export interface OutboundTargetPolicy {
  /** Permits loopback targets (127.0.0.0/8, ::1, localhost). Defaults to false (Web Host). */
  readonly allowLoopback?: boolean;
  /** Operator-configured allowlist of hostnames, wildcard hostnames (`*.corp.internal`), IPs, or CIDRs. */
  readonly allowlist?: readonly string[];
  /** Optional DNS lookup override for deterministic testing. */
  readonly dnsLookup?: (hostname: string) => Promise<readonly ResolvedAddress[]>;
}

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export interface ValidatedOutboundHost {
  readonly hostname: string;
  readonly addresses: readonly ResolvedAddress[];
}

export interface ValidatedOutboundUrl extends ValidatedOutboundHost {
  readonly url: URL;
}

export interface ValidatedHttpResponse {
  readonly status: number;
  readonly ok: boolean;
}

interface ParsedCidr {
  readonly family: 4 | 6;
  readonly network: bigint;
  readonly prefix: number;
}

type IpClassification = "public" | "loopback" | "private" | "metadata" | "unspecified" | "reserved";

const ALLOWED_SCHEMES = new Set(["http:", "https:"]);
const METADATA_HOSTNAMES = new Set(["metadata.google.internal", "metadata.goog", "instance-data"]);

/** Splits an operator allowlist env var (e.g. DATA_AGENT_OUTBOUND_ALLOWLIST) into normalized entries. */
export function parseOutboundAllowlist(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(/[\s,;]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** Default strict Web Host outbound policy: blocks loopback, private, link-local, and cloud metadata. */
export function resolveWebHostOutboundPolicy(
  env: Readonly<Record<string, string | undefined>> = process.env,
): OutboundTargetPolicy {
  return {
    allowLoopback: false,
    allowlist: parseOutboundAllowlist(env.DATA_AGENT_OUTBOUND_ALLOWLIST),
  };
}

/** Desktop Electron outbound policy: permits loopback for local models/DBs while still blocking private and cloud metadata. */
export function resolveDesktopOutboundPolicy(
  env: Readonly<Record<string, string | undefined>> = process.env,
): OutboundTargetPolicy {
  return {
    allowLoopback: true,
    allowlist: parseOutboundAllowlist(env.DATA_AGENT_OUTBOUND_ALLOWLIST),
  };
}

function normalizeHostname(raw: string): string {
  let host = raw.trim();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  // Strip IPv6 zone identifier (e.g. fe80::1%eth0 or fe80::1%25eth0).
  const zoneIndex = host.indexOf("%");
  if (zoneIndex !== -1) {
    host = host.slice(0, zoneIndex);
  }
  return host.replace(/\.+$/, "").toLowerCase();
}

function parseIpv4ToBigInt(input: string): bigint | undefined {
  const parts = input.split(".");
  if (parts.length !== 4) return undefined;
  let value = 0n;
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return undefined;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return undefined;
    value = (value << 8n) | BigInt(octet);
  }
  return value;
}

function parseIpv6ToBigInt(input: string): bigint | undefined {
  const normalized = normalizeHostname(input);
  if (!normalized.includes(":")) return undefined;

  let working = normalized;
  // Convert embedded dotted-quad IPv4 suffix (e.g. ::ffff:127.0.0.1) to two 16-bit hex groups.
  const lastColon = working.lastIndexOf(":");
  const tail = working.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIpv4ToBigInt(tail);
    if (v4 === undefined) return undefined;
    const high = Number((v4 >> 16n) & 0xffffn).toString(16);
    const low = Number(v4 & 0xffffn).toString(16);
    working = `${working.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const doubleColonParts = working.split("::");
  if (doubleColonParts.length > 2) return undefined;

  const left = doubleColonParts[0] ? doubleColonParts[0].split(":") : [];
  const right = doubleColonParts.length === 2 && doubleColonParts[1] ? doubleColonParts[1].split(":") : [];
  const missing = doubleColonParts.length === 2 ? 8 - (left.length + right.length) : 0;
  if (doubleColonParts.length === 1 && left.length !== 8) return undefined;
  if (doubleColonParts.length === 2 && missing < 1) return undefined;

  const groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (groups.length !== 8) return undefined;

  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return undefined;
    value = (value << 16n) | BigInt(parseInt(group, 16));
  }
  return value;
}

function parseIp(input: string): { readonly family: 4 | 6; readonly value: bigint } | undefined {
  const cleaned = normalizeHostname(input);
  const v4 = parseIpv4ToBigInt(cleaned);
  if (v4 !== undefined) return { family: 4, value: v4 };
  const v6 = parseIpv6ToBigInt(cleaned);
  if (v6 !== undefined) return { family: 6, value: v6 };
  return undefined;
}

function inCidr4(ip: bigint, network: bigint, prefix: number): boolean {
  const shift = BigInt(32 - prefix);
  return (ip >> shift) === (network >> shift);
}

function inCidr6(ip: bigint, network: bigint, prefix: number): boolean {
  const shift = BigInt(128 - prefix);
  return (ip >> shift) === (network >> shift);
}

const V4_RANGES = {
  unspecified: { net: 0x00000000n, prefix: 8 },        // 0.0.0.0/8
  private10: { net: 0x0a000000n, prefix: 8 },          // 10.0.0.0/8
  cgnat: { net: 0x64400000n, prefix: 10 },             // 100.64.0.0/10
  alibabaMetadata: { net: 0x646464c8n, prefix: 32 },   // 100.100.100.200/32
  loopback: { net: 0x7f000000n, prefix: 8 },           // 127.0.0.0/8
  linkLocal: { net: 0xa9fe0000n, prefix: 16 },         // 169.254.0.0/16 (AWS/GCP/Azure IMDS)
  private172: { net: 0xac100000n, prefix: 12 },        // 172.16.0.0/12
  private192: { net: 0xc0a80000n, prefix: 16 },        // 192.168.0.0/16
  multicast: { net: 0xe0000000n, prefix: 4 },          // 224.0.0.0/4
  reserved: { net: 0xf0000000n, prefix: 4 },           // 240.0.0.0/4
} as const;

const V6_AWS_IMDS = parseIpv6ToBigInt("fd00:ec2::254")!;
const V6_LINK_LOCAL_NET = parseIpv6ToBigInt("fe80::")!;
const V6_ULA_NET = parseIpv6ToBigInt("fc00::")!;
const V6_MULTICAST_NET = parseIpv6ToBigInt("ff00::")!;
const V6_IPV4_MAPPED_NET = parseIpv6ToBigInt("::ffff:0:0")!;
const V6_NAT64_WELL_KNOWN_NET = parseIpv6ToBigInt("64:ff9b::")!;
const V6_NAT64_LOCAL_NET = parseIpv6ToBigInt("64:ff9b:1::")!;
const V6_6TO4_NET = parseIpv6ToBigInt("2002::")!;

function classifyIpv4(ip: bigint): IpClassification {
  if (inCidr4(ip, V4_RANGES.linkLocal.net, V4_RANGES.linkLocal.prefix)) return "metadata";
  if (inCidr4(ip, V4_RANGES.alibabaMetadata.net, V4_RANGES.alibabaMetadata.prefix)) return "metadata";
  if (inCidr4(ip, V4_RANGES.unspecified.net, V4_RANGES.unspecified.prefix)) return "unspecified";
  if (inCidr4(ip, V4_RANGES.loopback.net, V4_RANGES.loopback.prefix)) return "loopback";
  if (inCidr4(ip, V4_RANGES.private10.net, V4_RANGES.private10.prefix)) return "private";
  if (inCidr4(ip, V4_RANGES.private172.net, V4_RANGES.private172.prefix)) return "private";
  if (inCidr4(ip, V4_RANGES.private192.net, V4_RANGES.private192.prefix)) return "private";
  if (inCidr4(ip, V4_RANGES.cgnat.net, V4_RANGES.cgnat.prefix)) return "private";
  if (inCidr4(ip, V4_RANGES.multicast.net, V4_RANGES.multicast.prefix)) return "reserved";
  if (inCidr4(ip, V4_RANGES.reserved.net, V4_RANGES.reserved.prefix)) return "reserved";
  return "public";
}

function classifyIpv6(ip: bigint): IpClassification {
  if (ip === 0n) return "unspecified";
  if (ip === 1n) return "loopback";
  if (ip === V6_AWS_IMDS) return "metadata";
  if (inCidr6(ip, V6_LINK_LOCAL_NET, 10)) return "metadata";
  // IPv4-mapped IPv6 (::ffff:0:0/96): evaluate embedded IPv4 address.
  if (inCidr6(ip, V6_IPV4_MAPPED_NET, 96)) {
    return classifyIpv4(ip & 0xffffffffn);
  }
  // Deprecated IPv4-compatible IPv6 (::/96 excluding :: and ::1).
  if ((ip >> 32n) === 0n && ip >= 2n) {
    return classifyIpv4(ip & 0xffffffffn);
  }
  // NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48) carry IPv4 in low 32 bits.
  if (inCidr6(ip, V6_NAT64_WELL_KNOWN_NET, 96) || inCidr6(ip, V6_NAT64_LOCAL_NET, 48)) {
    return classifyIpv4(ip & 0xffffffffn);
  }
  // 6to4 (2002::/16) embeds IPv4 in bits 16..47.
  if (inCidr6(ip, V6_6TO4_NET, 16)) {
    return classifyIpv4((ip >> 80n) & 0xffffffffn);
  }
  if (inCidr6(ip, V6_ULA_NET, 7)) return "private";
  if (inCidr6(ip, V6_MULTICAST_NET, 8)) return "reserved";
  return "public";
}

function classifyIpAddress(address: string): IpClassification {
  const parsed = parseIp(address);
  if (!parsed) return "reserved";
  return parsed.family === 4 ? classifyIpv4(parsed.value) : classifyIpv6(parsed.value);
}

function parseAllowlistCidr(entry: string): ParsedCidr | undefined {
  const slashIndex = entry.indexOf("/");
  if (slashIndex === -1) {
    const ip = parseIp(entry);
    if (!ip) return undefined;
    return { family: ip.family, network: ip.value, prefix: ip.family === 4 ? 32 : 128 };
  }
  const ipPart = entry.slice(0, slashIndex);
  const prefixText = entry.slice(slashIndex + 1);
  if (!/^\d+$/.test(prefixText)) return undefined;
  const ip = parseIp(ipPart);
  if (!ip) return undefined;
  const prefix = Number(prefixText);
  const maxPrefix = ip.family === 4 ? 32 : 128;
  if (prefix < 0 || prefix > maxPrefix) return undefined;
  return { family: ip.family, network: ip.value, prefix };
}

function matchesAllowlistHostname(hostname: string, allowlist: readonly string[]): boolean {
  const normalizedHost = normalizeHostname(hostname);
  for (const rawEntry of allowlist) {
    const entry = normalizeHostname(rawEntry);
    if (!entry || entry.includes("/")) continue;
    if (parseIp(entry)) continue;
    if (entry.startsWith("*.")) {
      const suffix = entry.slice(1); // ".corp.internal"
      if (normalizedHost.endsWith(suffix) && normalizedHost.length > suffix.length) return true;
    } else if (normalizedHost === entry) {
      return true;
    }
  }
  return false;
}

function matchesAllowlistIp(address: string, allowlist: readonly string[]): boolean {
  const parsed = parseIp(address);
  if (!parsed) return false;
  // Also allow an IPv4 CIDR entry to match an IPv4-mapped IPv6 address (after metadata guard).
  const embeddedV4 = parsed.family === 6 && inCidr6(parsed.value, V6_IPV4_MAPPED_NET, 96)
    ? parsed.value & 0xffffffffn
    : undefined;

  for (const rawEntry of allowlist) {
    const cidr = parseAllowlistCidr(rawEntry.trim());
    if (!cidr) continue;
    if (cidr.family === parsed.family) {
      const matched = cidr.family === 4
        ? inCidr4(parsed.value, cidr.network, cidr.prefix)
        : inCidr6(parsed.value, cidr.network, cidr.prefix);
      if (matched) return true;
    } else if (cidr.family === 4 && embeddedV4 !== undefined) {
      if (inCidr4(embeddedV4, cidr.network, cidr.prefix)) return true;
    }
  }
  return false;
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = normalizeHostname(hostname);
  return normalized === "localhost" || normalized.endsWith(".localhost");
}

function isMetadataHostname(hostname: string): boolean {
  const normalized = normalizeHostname(hostname);
  return METADATA_HOSTNAMES.has(normalized) || normalized.endsWith(".metadata.google.internal");
}

function assertIpAllowed(address: string, requestedHostname: string, policy: OutboundTargetPolicy): void {
  const classification = classifyIpAddress(address);
  if (classification === "public") return;

  // Cloud metadata and link-local ranges are NEVER allowlistable.
  if (classification === "metadata") {
    throw new Error(`OUTBOUND_TARGET_FORBIDDEN: 禁止访问链路本地或云元数据地址（${address}）`);
  }
  if (classification === "unspecified") {
    throw new Error(`OUTBOUND_TARGET_FORBIDDEN: 禁止访问未指定地址（${address}）`);
  }

  const allowlist = policy.allowlist ?? [];
  if (classification === "loopback") {
    if (policy.allowLoopback || matchesAllowlistIp(address, allowlist) || matchesAllowlistHostname(requestedHostname, allowlist)) {
      return;
    }
    throw new Error(`OUTBOUND_TARGET_FORBIDDEN: 禁止访问本机回环地址（${address}）`);
  }

  if (classification === "private") {
    if (matchesAllowlistIp(address, allowlist) || matchesAllowlistHostname(requestedHostname, allowlist)) {
      return;
    }
    throw new Error(`OUTBOUND_TARGET_FORBIDDEN: 禁止访问内网私有地址（${address}）`);
  }

  throw new Error(`OUTBOUND_TARGET_FORBIDDEN: 禁止访问保留或组播地址（${address}）`);
}

function canonicalizeHostLiteral(rawHost: string): string {
  const trimmed = rawHost.trim();
  if (!trimmed) throw new Error("OUTBOUND_TARGET_INVALID: 目标主机不能为空");
  if (/[\s/\\?#]/.test(trimmed)) {
    throw new Error(`OUTBOUND_TARGET_INVALID: 目标主机格式非法（${trimmed}）`);
  }
  const stripped = normalizeHostname(trimmed);
  if (!stripped) throw new Error("OUTBOUND_TARGET_INVALID: 目标主机不能为空");

  // Already a standard IPv4 or IPv6 literal.
  if (parseIp(stripped)) return stripped;

  // Use WHATWG URL parser to canonicalize shorthand/octal/hex/decimal IPv4 literals (e.g. 2130706433, 0x7f000001, 127.1).
  try {
    const probe = new URL(`http://${stripped}/`);
    return normalizeHostname(probe.hostname);
  } catch {
    throw new Error(`OUTBOUND_TARGET_INVALID: 目标主机格式非法（${trimmed}）`);
  }
}

/**
 * Synchronous validation of URL syntax, scheme (`http:` or `https:` only), metadata/localhost names,
 * and literal IP ranges. Use `validateOutboundUrl` before opening any network connection so DNS is checked too.
 */
export function assertOutboundUrlSyntaxAndLiteralAllowed(
  rawUrl: string,
  policy: OutboundTargetPolicy = resolveWebHostOutboundPolicy(),
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`OUTBOUND_TARGET_INVALID: URL 格式非法（${rawUrl}）`);
  }
  if (!ALLOWED_SCHEMES.has(parsed.protocol)) {
    throw new Error(`OUTBOUND_TARGET_FORBIDDEN: 仅允许 http 或 https 协议（收到 ${parsed.protocol}）`);
  }
  const hostname = normalizeHostname(parsed.hostname);
  if (!hostname) {
    throw new Error(`OUTBOUND_TARGET_INVALID: URL 缺少主机名（${rawUrl}）`);
  }
  assertOutboundHostSyntaxAndLiteralAllowed(hostname, policy);
  return parsed;
}

/**
 * Synchronous validation of a database or service hostname (rejects metadata hostnames,
 * disallowed localhost, and disallowed IP literals including shorthand IPv4 / IPv4-mapped IPv6).
 */
export function assertOutboundHostSyntaxAndLiteralAllowed(
  rawHost: string,
  policy: OutboundTargetPolicy = resolveWebHostOutboundPolicy(),
): string {
  const hostname = canonicalizeHostLiteral(rawHost);
  if (isMetadataHostname(hostname)) {
    throw new Error(`OUTBOUND_TARGET_FORBIDDEN: 禁止访问云元数据主机（${hostname}）`);
  }
  const allowlist = policy.allowlist ?? [];
  if (isLoopbackHostname(hostname)) {
    if (!policy.allowLoopback && !matchesAllowlistHostname(hostname, allowlist)) {
      throw new Error(`OUTBOUND_TARGET_FORBIDDEN: 禁止访问本机回环主机（${hostname}）`);
    }
  }
  if (parseIp(hostname)) {
    assertIpAllowed(hostname, hostname, policy);
  }
  return hostname;
}

async function resolveAllAddresses(hostname: string, policy: OutboundTargetPolicy): Promise<readonly ResolvedAddress[]> {
  const literal = parseIp(hostname);
  if (literal) {
    return [{ address: hostname, family: literal.family }];
  }
  const lookupFn = policy.dnsLookup ?? (async (host: string): Promise<readonly ResolvedAddress[]> => {
    const records = await dnsLookupPromise(host, { all: true, verbatim: true });
    return records.map((record) => ({
      address: record.address,
      family: record.family === 6 ? 6 : 4,
    }));
  });
  let records: readonly ResolvedAddress[];
  try {
    records = await lookupFn(hostname);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`OUTBOUND_TARGET_DNS_FAILED: 无法解析目标主机 ${hostname}（${reason}）`);
  }
  if (!records || records.length === 0) {
    throw new Error(`OUTBOUND_TARGET_DNS_FAILED: 目标主机 ${hostname} 未返回任何 DNS 解析记录`);
  }
  return records;
}

/**
 * Full async validation of a host: validates syntax/literals, resolves every A and AAAA record,
 * and rejects if ANY resolved IP falls into a disallowed range.
 */
export async function validateOutboundHost(
  rawHost: string,
  policy: OutboundTargetPolicy = resolveWebHostOutboundPolicy(),
): Promise<ValidatedOutboundHost> {
  const hostname = assertOutboundHostSyntaxAndLiteralAllowed(rawHost, policy);
  const addresses = await resolveAllAddresses(hostname, policy);
  for (const record of addresses) {
    assertIpAllowed(record.address, hostname, policy);
  }
  return { hostname, addresses };
}

/**
 * Full async validation of an HTTP/HTTPS URL: validates scheme, syntax, literals, and every
 * resolved A and AAAA record.
 */
export async function validateOutboundUrl(
  rawUrl: string,
  policy: OutboundTargetPolicy = resolveWebHostOutboundPolicy(),
): Promise<ValidatedOutboundUrl> {
  const url = assertOutboundUrlSyntaxAndLiteralAllowed(rawUrl, policy);
  const hostname = normalizeHostname(url.hostname);
  const addresses = await resolveAllAddresses(hostname, policy);
  for (const record of addresses) {
    assertIpAllowed(record.address, hostname, policy);
  }
  return { url, hostname, addresses };
}

/**
 * Sends an HTTP/HTTPS request pinned to the validated IP addresses returned by `validateOutboundUrl`,
 * preventing DNS rebinding while preserving `Host` header and TLS SNI/certificate validation.
 * Rejects HTTP 3xx redirects rather than following them.
 */
export async function sendValidatedHttpRequest(
  rawUrl: string,
  init: {
    readonly method?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly signal?: AbortSignal;
  } = {},
  policy: OutboundTargetPolicy = resolveWebHostOutboundPolicy(),
): Promise<ValidatedHttpResponse> {
  const validated = await validateOutboundUrl(rawUrl, policy);
  const transport = validated.url.protocol === "https:" ? https : http;

  const pinnedLookup: typeof dnsLookupDefault = ((_hostname: string, options: unknown, callback: unknown) => {
    const cb = (typeof options === "function" ? options : callback) as (
      err: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number,
    ) => void;
    const all = typeof options === "object" && options !== null && Boolean((options as { all?: boolean }).all);
    if (all) {
      cb(null, validated.addresses.map((entry) => ({ address: entry.address, family: entry.family })));
      return;
    }
    const first = validated.addresses[0]!;
    cb(null, first.address, first.family);
  }) as typeof dnsLookupDefault;

  return new Promise<ValidatedHttpResponse>((resolve, reject) => {
    const req = transport.request(
      validated.url,
      {
        method: init.method ?? "GET",
        headers: init.headers,
        signal: init.signal,
        lookup: pinnedLookup,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        // Drain/destroy response body without buffering or exposing upstream content.
        res.resume();
        if (status >= 300 && status < 400) {
          res.destroy();
          reject(new Error(`OUTBOUND_TARGET_FORBIDDEN: 目标地址返回重定向 (HTTP ${status})，已拒绝跟随重定向`));
          return;
        }
        resolve({ status, ok: status >= 200 && status < 300 });
      },
    );
    req.on("error", reject);
    if (init.body !== undefined) {
      req.write(init.body);
    }
    req.end();
  });
}

/**
 * Returns a `fetch`-compatible function that validates every request URL against `policy`
 * (including DNS resolution and IP range blocking) and disables HTTP redirects (`redirect: "error"`).
 */
export function createValidatedFetch(
  policy: OutboundTargetPolicy = resolveWebHostOutboundPolicy(),
  baseFetch: typeof fetch = fetch,
): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    await validateOutboundUrl(url, policy);
    return baseFetch(input, { ...init, redirect: "error" });
  };
}

/** Convenience re-export for tests checking whether a string is a literal IP. */
export function isIpLiteral(value: string): boolean {
  return isIP(normalizeHostname(value)) !== 0 || parseIp(value) !== undefined;
}
