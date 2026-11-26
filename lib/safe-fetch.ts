import "server-only";
import dns from "node:dns/promises";
import net from "node:net";

/** An IPv6 address as its 8 groups (a dotted IPv4 tail becomes two groups), or null. */
function ipv6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase().split("%")[0];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    if (!net.isIPv4(v4[1])) return null;
    const [a, b, c, d] = v4[1].split(".").map(Number);
    s = `${s.slice(0, -v4[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(fill).fill("0"), ...tail].map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return groups.length === 8 && groups.every((g) => !Number.isNaN(g)) ? groups : null;
}

const v4From = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/** Loopback, private, link-local and carrier-grade NAT addresses (IPv4 and IPv6, including IPv4 hidden in IPv6). */
export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const g = ipv6Groups(ip);
  if (!g) return true; // can't read it: treat as private
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  // ::ffff:a.b.c.d (mapped), ::a.b.c.d (compatible, also :: and ::1), 64:ff9b::a.b.c.d (NAT64), 2002:AABB:CCDD:: (6to4)
  if (zero(0, 5) && (g[5] === 0xffff || g[5] === 0)) return zero(0, 8) || isPrivateIp(v4From(g[6], g[7]));
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return isPrivateIp(v4From(g[6], g[7]));
  if (g[0] === 0x2002) return isPrivateIp(v4From(g[1], g[2]));
  const first = g[0];
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xffc0) === 0xfec0 || (first & 0xff00) === 0xff00;
}

const sizeText = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

/**
 * https-only download that refuses private/loopback hosts (also after
 * redirects) and stops at `maxBytes`. Used for files a chat hands the MCP
 * tools by link, so a link can't make the server read its own network.
 */
export async function fetchPublicUrl(rawUrl: string, maxBytes: number, timeoutMs = 15_000): Promise<{ buffer: Buffer; contentType: string; url: URL }> {
  let url = new URL(rawUrl);
  for (let hop = 0; hop < 4; hop++) {
    if (url.protocol !== "https:") throw new Error("Only https:// URLs are allowed.");
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(host)) {
      if (isPrivateIp(host)) throw new Error("That URL points to a private address.");
    } else {
      const addrs = await dns.lookup(host, { all: true });
      if (addrs.length === 0 || addrs.some((a) => isPrivateIp(a.address))) throw new Error("That URL's host is not publicly reachable.");
    }
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": "adsbyshoaib-dashboard/1.0" } });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      url = new URL(location, url);
      continue;
    }
    if (!res.ok) throw new Error(`Could not download the file: HTTP ${res.status}.`);
    if (Number(res.headers.get("content-length") ?? 0) > maxBytes) throw new Error(`File is larger than ${sizeText(maxBytes)}.`);
    // Read in chunks so a server that lies about (or omits) its length can't fill memory.
    const reader = res.body?.getReader();
    if (!reader) throw new Error("The download was empty.");
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`File is larger than ${sizeText(maxBytes)}.`);
      }
      chunks.push(value);
    }
    return { buffer: Buffer.concat(chunks), contentType: res.headers.get("content-type") ?? "", url };
  }
  throw new Error("Too many redirects.");
}
