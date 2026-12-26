import type { LookupAddress } from 'node:dns';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { LookupFunction } from 'node:net';

export class UnsafeUrlError extends Error {
  public readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

export interface SafeResolvedUrl {
  url: URL;
  addresses: LookupAddress[];
  httpAgent: http.Agent;
  httpsAgent: https.Agent;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'host.docker.internal',
  'gateway.docker.internal',
  'metadata.google.internal',
  'metadata',
  'redis',
]);

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }

  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function expandIpv6ToHextets(ip: string): number[] | null {
  // Strip IPv6 zone index if present (e.g., fe80::1%eth0)
  const clean = ip.split('%')[0].toLowerCase();
  let working = clean;

  // Handle embedded IPv4 dotted-quad at the end (e.g., ::ffff:127.0.0.1)
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
    const ipv4Part = working.slice(lastColon + 1);
    if (!net.isIPv4(ipv4Part)) return null;
    const octets = ipv4Part.split('.').map(Number);
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon)}:${high}:${low}`;
  }

  const doubleColonParts = working.split('::');
  if (doubleColonParts.length > 2) return null;

  const left = doubleColonParts[0] ? doubleColonParts[0].split(':').filter(Boolean) : [];
  const right =
    doubleColonParts.length === 2 && doubleColonParts[1]
      ? doubleColonParts[1].split(':').filter(Boolean)
      : [];

  let groups: string[];
  if (doubleColonParts.length === 2) {
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return null;
    groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  } else {
    groups = left;
  }

  if (groups.length !== 8) return null;

  const hextets: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    hextets.push(parseInt(g, 16));
  }
  return hextets;
}

function hextetsToIpv4(hHigh: number, hLow: number): string {
  return `${(hHigh >> 8) & 0xff}.${hHigh & 0xff}.${(hLow >> 8) & 0xff}.${hLow & 0xff}`;
}

function isPrivateIpv6(ip: string): boolean {
  const h = expandIpv6ToHextets(ip);
  if (!h) return true;

  // ::/128 (unspecified) and ::1/128 (loopback)
  const first7Zero = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0 && h[6] === 0;
  if (first7Zero && (h[7] === 0 || h[7] === 1)) return true;

  // ::ffff:0:0/96 (IPv4-mapped IPv6, covers both dotted-quad & hex forms like ::ffff:7f00:1)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
    return isPrivateIpv4(hextetsToIpv4(h[6], h[7]));
  }

  // ::/96 (deprecated IPv4-compatible IPv6)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    return isPrivateIpv4(hextetsToIpv4(h[6], h[7]));
  }

  // 64:ff9b::/96 & 64:ff9b:1::/48 (NAT64 well-known / local-use prefix)
  if (h[0] === 0x0064 && h[1] === 0xff9b) {
    if (h[2] === 0x0001) return true;
    if (h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
      return isPrivateIpv4(hextetsToIpv4(h[6], h[7]));
    }
  }

  // 2002::/16 (6to4 embeds IPv4 in h[1], h[2])
  if (h[0] === 0x2002) {
    return isPrivateIpv4(hextetsToIpv4(h[1], h[2]));
  }

  // 100::/64 (Discard-Only)
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;

  // 2001:db8::/32 (Documentation) & 2001::/32 (Teredo)
  if (h[0] === 0x2001 && (h[1] === 0x0db8 || h[1] === 0x0000)) return true;

  // fc00::/7 (Unique Local)
  if ((h[0] & 0xfe00) === 0xfc00) return true;

  // fe80::/10 (Link-Local) & fec0::/10 (Site-Local)
  if ((h[0] & 0xffc0) === 0xfe80 || (h[0] & 0xffc0) === 0xfec0) return true;

  // ff00::/8 (Multicast)
  if ((h[0] & 0xff00) === 0xff00) return true;

  return false;
}

function isPrivateIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version === 6) return isPrivateIpv6(ip);
  return true;
}

function createPinnedLookup(addresses: LookupAddress[]): LookupFunction {
  return ((_hostname, options, callback) => {
    const cb = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'object' && options !== null ? options : {};
    if (opts.all) {
      (cb as (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void)(null, addresses);
      return;
    }
    const chosen =
      (opts.family ? addresses.find((a) => a.family === opts.family) : undefined) || addresses[0];
    (cb as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
      null,
      chosen.address,
      chosen.family
    );
  }) as LookupFunction;
}

export async function resolveSafeExternalUrl(rawUrl: string): Promise<SafeResolvedUrl> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UnsafeUrlError('URL tidak valid.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UnsafeUrlError('URL harus menggunakan protokol http:// atau https://.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new UnsafeUrlError('Hostname URL tidak valid.');
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new UnsafeUrlError('URL ke host internal/lokal tidak diperbolehkan (proteksi SSRF).');
  }

  let addresses: LookupAddress[];
  const ipVersion = net.isIP(hostname);
  if (ipVersion) {
    if (isPrivateIp(hostname)) {
      throw new UnsafeUrlError('URL ke alamat IP private/loopback tidak diperbolehkan (proteksi SSRF).');
    }
    addresses = [{ address: hostname, family: ipVersion }];
  } else {
    try {
      addresses = await dns.lookup(hostname, { all: true });
    } catch {
      throw new UnsafeUrlError(`Hostname "${hostname}" tidak dapat di-resolve.`);
    }

    if (!addresses.length) {
      throw new UnsafeUrlError(`Hostname "${hostname}" tidak memiliki alamat IP valid.`);
    }

    for (const entry of addresses) {
      if (isPrivateIp(entry.address)) {
        throw new UnsafeUrlError(
          `Hostname "${hostname}" mengarah ke IP internal/private dan diblokir (proteksi SSRF).`
        );
      }
    }
  }

  const lookup = createPinnedLookup(addresses);
  const httpAgent = new http.Agent({ lookup });
  const httpsAgent = new https.Agent({ lookup });

  return {
    url: parsed,
    addresses,
    httpAgent,
    httpsAgent,
  };
}

export async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  const resolved = await resolveSafeExternalUrl(rawUrl);
  return resolved.url;
}
