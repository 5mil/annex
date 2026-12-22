/** Public-web rules for Annex. No path guessing, no non-government hosts. */

const GOV_HOST =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:gov|mil)$/;

const TRACKING = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid"];

const V4_BLOCKS: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["100.64.0.0", 10],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

export const USER_AGENT =
  "Mozilla/5.0 (compatible; AnnexPublicScanner/1.0; public-web reader; honors robots.txt on followed links)";

export function hostKey(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}

export function canonicalUrl(raw: string, base?: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim(), base);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  u.protocol = "https:";
  u.hash = "";
  u.username = "";
  u.password = "";
  u.hostname = u.hostname.toLowerCase().replace(/\.$/, "");
  for (const key of TRACKING) u.searchParams.delete(key);
  const entries = [...u.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
  u.search = "";
  for (const [k, v] of entries) u.searchParams.append(k, v);
  return u.href;
}

export function policyError(raw: string): string | null {
  const href = canonicalUrl(raw);
  if (!href) return "Use a full web address, like https://www.oge.gov/";
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return "That address could not be read.";
  }
  if (u.port && u.port !== "443") return "Only ordinary public web addresses are read.";
  if (u.hostname.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname)) {
    return "Use the site’s name, not a numeric address.";
  }
  if (/[^\x00-\x7F]/.test(u.hostname)) return "Use the plain ASCII form of the address.";
  if (!GOV_HOST.test(u.hostname)) return "Annex only reads public .gov and .mil websites.";
  return null;
}

export function isGovHttps(href: string): boolean {
  return policyError(href) === null;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((part) => Number(part));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return (((nums[0] << 24) | (nums[1] << 16) | (nums[2] << 8) | nums[3]) >>> 0);
}

function inCidr(ip: number, base: string, bits: number): boolean {
  const b = ipv4ToInt(base);
  if (b === null) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ip & mask) === (b & mask);
}

/** True when an address must not be fetched (loopback, link-local, private, reserved). */
export function isBlockedIp(ip: string): boolean {
  const raw = ip.toLowerCase().split("%")[0];
  const mapped = raw.startsWith("::ffff:") ? raw.slice(7) : raw;
  if (!mapped.includes(":")) {
    const n = ipv4ToInt(mapped);
    if (n === null) return true;
    return V4_BLOCKS.some(([base, bits]) => inCidr(n, base, bits));
  }
  if (raw === "::1" || raw === "::") return true;
  const headHex = raw.split(":").find((part) => part.length > 0) ?? "0";
  const head = Number.parseInt(headHex, 16);
  if (!Number.isFinite(head)) return true;
  if (head >= 0xfc00 && head <= 0xfdff) return true;
  if (head >= 0xfe80 && head <= 0xfebf) return true;
  if (head >= 0xff00) return true;
  return false;
}
