import { lookup } from "node:dns/promises";
import { load } from "cheerio";
import {
  USER_AGENT,
  canonicalUrl,
  hostKey,
  isBlockedIp,
  isGovHttps,
  policyError,
} from "./policy";
import { classifyPath, isAccountPath, isSearchUrl, linkPriority } from "./rank";
import { scoreDocument } from "./rubric";
import type { FileHit, InspectInput, InspectResult } from "./types";

const UA_TOKEN = "annexpublicscanner";
const hits: number[] = [];

type RobotsGroup = { agents: string[]; allow: string[]; disallow: string[] };
type Robots = { groups: RobotsGroup[]; sitemaps: string[] };

const robotsCache = new Map<string, { at: number; robots: Robots | null; note: string }>();

function allowInspect(): boolean {
  const now = Date.now();
  while (hits.length && now - hits[0] > 60_000) hits.shift();
  if (hits.length >= 90) return false;
  hits.push(now);
  return true;
}

async function assertResolvable(hostname: string): Promise<string | null> {
  let records: { address: string }[];
  try {
    records = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    return "That host did not resolve.";
  }
  if (records.length === 0) return "That host did not resolve.";
  if (records.some((record) => isBlockedIp(record.address))) {
    return "That host does not point at the public web.";
  }
  return null;
}

async function pull(href: string, bytes: number): Promise<{ status: number; type: string; body: string; finalUrl: string }> {
  const seen = new Set<string>();
  let current = href;
  for (let hop = 0; hop < 5; hop += 1) {
    if (seen.has(current)) throw new Error("The site redirected in a loop.");
    seen.add(current);
    const error = policyError(current);
    if (error) throw new Error(error);
    const u = new URL(current);
    const blocked = await assertResolvable(u.hostname);
    if (blocked) throw new Error(blocked);
    const res = await fetch(current, {
      redirect: "manual",
      headers: {
        "user-agent": USER_AGENT,
        accept: "text/html,application/xhtml+xml,text/plain,application/json,text/csv,application/xml;q=0.8,*/*;q=0.2",
        "accept-language": "en",
      },
      signal: AbortSignal.timeout(9000),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      await res.body?.cancel();
      if (!loc) throw new Error("The site redirected without saying where.");
      const next = canonicalUrl(loc, current);
      if (!next) throw new Error("The redirect left the public web.");
      current = next;
      continue;
    }
    const len = Number(res.headers.get("content-length") || 0);
    if (len > bytes) {
      await res.body?.cancel();
      throw new Error("That response is too large to read.");
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > bytes) throw new Error("That response is too large to read.");
    const type = res.headers.get("content-type") || "";
    const charset = /charset=([^;]+)/i.exec(type)?.[1]?.replace(/"/g, "").trim() || "utf-8";
    let body = "";
    try {
      body = new TextDecoder(charset).decode(buf);
    } catch {
      body = new TextDecoder("utf-8").decode(buf);
    }
    if (body.includes("\u0000")) throw new Error("That response is not a text page.");
    return { status: res.status, type, body, finalUrl: current };
  }
  throw new Error("Too many redirects.");
}

function parseRobots(text: string): Robots {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const split = line.indexOf(":");
    if (split < 0) continue;
    const key = line.slice(0, split).trim().toLowerCase();
    const value = line.slice(split + 1).trim();
    if (key === "sitemap" && value) {
      sitemaps.push(value);
      continue;
    }
    if (key === "user-agent") {
      const agent = value.toLowerCase();
      if (!current || current.allow.length || current.disallow.length) {
        current = { agents: [agent], allow: [], disallow: [] };
        groups.push(current);
      } else {
        current.agents.push(agent);
      }
      continue;
    }
    if (!current) continue;
    if (key === "allow") current.allow.push(value);
    if (key === "disallow") current.disallow.push(value);
  }
  return { groups, sitemaps };
}

function robotsAllow(robots: Robots | null, path: string): boolean {
  if (!robots) return true;
  const specific = robots.groups.find((group) =>
    group.agents.some((agent) => agent !== "*" && UA_TOKEN.includes(agent.replace("*", "")) && agent.length > 1),
  );
  const group =
    specific ??
    robots.groups.find((item) => item.agents.includes("*")) ??
    robots.groups.find((item) => item.agents.some((agent) => UA_TOKEN.includes(agent)));
  if (!group) return true;
  const rules = [
    ...group.allow.filter(Boolean).map((pathRule) => ({ pathRule, allow: true })),
    ...group.disallow.filter(Boolean).map((pathRule) => ({ pathRule, allow: false })),
  ];
  const matching = rules.filter((rule) => path.startsWith(rule.pathRule));
  if (matching.length === 0) return true;
  matching.sort((a, b) => b.pathRule.length - a.pathRule.length);
  return matching[0].allow;
}

async function robotsFor(origin: string): Promise<{ robots: Robots | null; note: string }> {
  const key = new URL(origin).hostname.toLowerCase();
  const cached = robotsCache.get(key);
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached;
  let robots: Robots | null = null;
  let note = "No robots.txt was found, so followed links are read with a light cap.";
  try {
    const result = await pull(`${origin}/robots.txt`, 200_000);
    if (result.status >= 200 && result.status < 300 && result.body.trim()) {
      robots = parseRobots(result.body);
      const homeAllowed = robotsAllow(robots, "/");
      note = homeAllowed
        ? "robots.txt allows this reader to follow public links."
        : "robots.txt asks crawlers not to wander. Annex still reads the address you typed, and skips disallowed paths.";
    }
  } catch {
    note = "robots.txt could not be read. Annex will follow only links from pages it opens, within the cap.";
  }
  const record = { at: Date.now(), robots, note };
  robotsCache.set(key, record);
  return record;
}

function sitemapRank(url: string): number {
  const value = url.toLowerCase();
  if (/(image|video|news)/.test(value)) return 0;
  if (/(page|report|document|content|post)/.test(value)) return 2;
  return 1;
}

function xmlLocs(xml: string): string[] {
  const out: string[] = [];
  const re = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  for (const match of xml.matchAll(re)) {
    const amp = "&" + "amp;";
    const loc = match[1]?.replaceAll(amp, "&").trim();
    if (loc) out.push(loc);
    if (out.length >= 400) break;
  }
  return out;
}

async function sitemapUrls(robots: Robots | null, pageUrl: string): Promise<string[]> {
  const seeds = (robots?.sitemaps ?? [])
    .map((item) => canonicalUrl(item, pageUrl))
    .filter((item): item is string => !!item && isGovHttps(item));
  const queue = [...seeds].sort((a, b) => sitemapRank(b) - sitemapRank(a)).slice(0, 2);
  const seen = new Set<string>();
  const pages: string[] = [];
  let fetched = 0;
  while (queue.length && fetched < 3 && pages.length < 80) {
    const next = queue.shift();
    if (!next || seen.has(next)) continue;
    seen.add(next);
    fetched += 1;
    try {
      const result = await pull(next, 400_000);
      if (result.status < 200 || result.status >= 300) continue;
      const locs = xmlLocs(result.body)
        .map((item) => canonicalUrl(item, next))
        .filter((item): item is string => !!item && isGovHttps(item));
      const children = locs.filter((item) => /\.xml($|\?)/i.test(item));
      const docs = locs.filter((item) => !/\.xml($|\?)/i.test(item));
      pages.push(...docs);
      if (children.length && fetched < 3) {
        queue.push(...children.sort((a, b) => sitemapRank(b) - sitemapRank(a)).slice(0, 2));
      }
    } catch {
      /* A missing sitemap should not fail the page the person asked for. */
    }
  }
  return pages;
}

function visibleText(html: string): { title: string; text: string; links: { href: string; text: string }[] } {
  const $ = load(html);
  const links: { href: string; text: string }[] = [];
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (!href) return;
    const text = $(el).text().replace(/\s+/g, " ").trim().slice(0, 180);
    links.push({ href, text });
  });
  $("script, style, noscript, svg, iframe, canvas").remove();
  $("nav, footer, [role='navigation']").remove();
  $("a[href^='#']").each((_, el) => {
    const label = $(el).text().replace(/\s+/g, " ").trim();
    if (/^skip to\b/i.test(label)) $(el).remove();
  });
  const title = $("title").first().text().replace(/\s+/g, " ").trim() || $("h1").first().text().replace(/\s+/g, " ").trim();
  const text = $("body").text().replace(/\s+/g, " ").trim();
  return { title, text: text.slice(0, 40_000), links };
}

function sameHost(href: string, host: string, crossGov: boolean): boolean {
  try {
    const key = hostKey(new URL(href).hostname);
    if (crossGov) return isGovHttps(href);
    return key === host;
  } catch {
    return false;
  }
}

export async function runInspect(input: InspectInput): Promise<InspectResult> {
  if (!allowInspect()) {
    return {
      ok: false,
      url: input.url,
      skipped: "limit",
      message: "Too many pages at once. Wait a moment, then continue.",
      robotsNote: null,
    };
  }
  const href = canonicalUrl(input.url);
  const rejected = href ? policyError(href) : "Use a full web address.";
  if (!href || rejected) {
    return { ok: false, url: input.url, skipped: "policy", message: rejected || "Use a full web address.", robotsNote: null };
  }

  const originHost = hostKey(new URL(href).hostname);
  if (input.mode === "follow" && !input.crossGov && originHost !== input.host) {
    return {
      ok: false,
      url: href,
      skipped: "policy",
      message: "That link leaves the host you started on.",
      robotsNote: null,
    };
  }

  let robotsNote: string | null = null;
  let robots: Robots | null = null;
  try {
    const origin = `https://${new URL(href).hostname}`;
    const loaded = await robotsFor(origin);
    robots = loaded.robots;
    robotsNote = loaded.note;
    if (input.mode === "follow" && !robotsAllow(robots, new URL(href).pathname || "/")) {
      return {
        ok: false,
        url: href,
        skipped: "robots",
        message: "robots.txt asks readers not to open this path.",
        robotsNote,
      };
    }
  } catch {
    robotsNote = "robots.txt could not be checked for this host.";
  }

  let pulled: { status: number; type: string; body: string; finalUrl: string };
  try {
    pulled = await pull(href, 700_000);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The page could not be opened.";
    return { ok: false, url: href, skipped: "error", message, robotsNote };
  }

  const finalHost = hostKey(new URL(pulled.finalUrl).hostname);
  if (!isGovHttps(pulled.finalUrl)) {
    return { ok: false, url: href, skipped: "policy", message: "The page redirected off .gov and .mil.", robotsNote };
  }
  if (input.mode === "follow" && !input.crossGov && finalHost !== input.host) {
    return {
      ok: false,
      url: pulled.finalUrl,
      skipped: "policy",
      message: "A redirect left the host you started on.",
      robotsNote,
    };
  }
  if (pulled.status < 200 || pulled.status >= 300) {
    const bot = pulled.status === 401 || pulled.status === 403 || pulled.status === 429;
    return {
      ok: false,
      url: pulled.finalUrl,
      skipped: bot ? "bot" : "error",
      message: bot
        ? `The site refused this reader (${pulled.status}). The page may still open in a normal browser.`
        : `The site answered ${pulled.status}.`,
      robotsNote,
    };
  }

  const type = pulled.type.toLowerCase();
  const textual =
    type.includes("text/html") ||
    type.includes("application/xhtml") ||
    type.includes("text/plain") ||
    type.includes("text/csv") ||
    type.includes("application/json") ||
    type.includes("xml") ||
    type === "" ||
    /<(html|body|a )\b/i.test(pulled.body.slice(0, 1500));
  if (!textual) {
    return {
      ok: false,
      url: pulled.finalUrl,
      skipped: "type",
      message: "That address is not a text page, so Annex did not download it.",
      robotsNote,
    };
  }

  const isHtml = type.includes("html") || type.includes("xhtml") || /<(html|body)\b/i.test(pulled.body.slice(0, 2000));
  const kind = isHtml ? "html" : "text";
  let title = "";
  let text = "";
  let rawLinks: { href: string; text: string }[] = [];
  if (isHtml) {
    const extracted = visibleText(pulled.body);
    title = extracted.title;
    text = extracted.text;
    rawLinks = extracted.links;
  } else {
    title = decodeURIComponent(new URL(pulled.finalUrl).pathname.split("/").pop() || "Text file");
    text = pulled.body.slice(0, 40_000);
  }

  if (/just a moment|attention required|access denied|cf-browser-verification/i.test(title) && text.length < 800) {
    return {
      ok: false,
      url: pulled.finalUrl,
      skipped: "bot",
      message: "The site put up a bot wall. Annex will not try to get around it.",
      robotsNote,
    };
  }

  const scored = scoreDocument({ url: pulled.finalUrl, title, text, kind });
  const lockHost = input.mode === "seed" ? finalHost : input.host || finalHost;
  const files: FileHit[] = [];
  const next: { url: string; anchor: string }[] = [];
  const seenFiles = new Set<string>();
  const seenNext = new Set<string>();

  const consider = (raw: string, anchor: string) => {
    const absolute = canonicalUrl(raw, pulled.finalUrl);
    if (!absolute || !isGovHttps(absolute) || absolute.length > 500) return;
    if (!sameHost(absolute, lockHost, input.crossGov)) return;
    let path = "/";
    try {
      path = new URL(absolute).pathname;
    } catch {
      return;
    }
    if (isAccountPath(path) || isSearchUrl(absolute)) return;
    const classified = classifyPath(path);
    if (classified.kind === "skip") return;
    if (classified.kind === "file") {
      if (seenFiles.has(absolute) || files.length >= 24) return;
      seenFiles.add(absolute);
      files.push({
        url: absolute,
        label: anchor || classified.label,
        kind: classified.label,
      });
      return;
    }
    if (seenNext.has(absolute) || absolute === pulled.finalUrl) return;
    seenNext.add(absolute);
    next.push({ url: absolute, anchor });
  };

  for (const link of rawLinks) consider(link.href, link.text);

  if (input.mode === "seed") {
    try {
      const fromSitemap = await sitemapUrls(robots, pulled.finalUrl);
      for (const item of fromSitemap) consider(item, "");
    } catch {
      /* already best-effort */
    }
  }

  next.sort((a, b) => linkPriority(b.url, b.anchor) - linkPriority(a.url, a.anchor));

  return {
    ok: true,
    host: finalHost,
    robotsNote,
    files,
    nextUrls: next.slice(0, 50).map((item) => item.url),
    page: {
      url: pulled.finalUrl,
      title: title || pulled.finalUrl,
      excerpt: scored.excerpt,
      kind,
      status: pulled.status,
      score: scored.score,
      flags: scored.flags,
      reasons: scored.reasons,
      textLength: text.length,
    },
  };
}
