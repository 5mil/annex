/** How eagerly a publicly linked URL should be read next. Path keywords only — no wordlist. */

const HOT =
  /(foia|oig|audit|inspector|whistle|disclosure|reading-room|docket|solicitation|minutes|transcript|dataset|handbook|manual|grant|budget|finding|deficiency|waiver|pre-decisional|improper|weakness)/i;

const WARM = /(report|data|archive|staff|directory|comment|notice|policy|order|oversight|investigation)/i;

export function linkPriority(url: string, anchor = ""): number {
  let path = "";
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    return 0;
  }
  const blob = `${path} ${anchor.toLowerCase()}`;
  let score = 0;
  if (HOT.test(blob)) score += 10;
  if (WARM.test(blob)) score += 4;
  const depth = path.split("/").filter(Boolean).length;
  score += Math.min(depth, 5);
  if (depth <= 1) score -= 3;
  return score;
}

const PAGE_EXT = new Set([
  "html",
  "htm",
  "php",
  "asp",
  "aspx",
  "cfm",
  "jsp",
  "shtml",
  "xhtml",
]);

const TEXT_EXT = new Set(["txt", "csv", "tsv", "json", "xml"]);

const FILE_EXT: Record<string, string> = {
  pdf: "PDF",
  xls: "Spreadsheet",
  xlsx: "Spreadsheet",
  doc: "Document",
  docx: "Document",
  ppt: "Slides",
  pptx: "Slides",
  zip: "Archive",
  gz: "Archive",
};

const SKIP_EXT = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "svg",
  "webp",
  "ico",
  "css",
  "js",
  "mjs",
  "map",
  "woff",
  "woff2",
  "ttf",
  "eot",
  "mp4",
  "mp3",
  "webm",
  "avi",
  "mov",
  "wasm",
  "exe",
  "dmg",
  "apk",
  "iso",
  "bin",
  "rss",
]);

export type LinkClass =
  | { kind: "page"; text: boolean }
  | { kind: "file"; label: string }
  | { kind: "skip" };

export function classifyPath(pathname: string): LinkClass {
  const lower = pathname.toLowerCase();
  if (lower.includes("/cdn-cgi/")) return { kind: "skip" };
  const match = lower.match(/\.([a-z0-9]{1,5})$/);
  if (!match) return { kind: "page", text: false };
  const ext = match[1];
  if (PAGE_EXT.has(ext)) return { kind: "page", text: false };
  if (TEXT_EXT.has(ext)) return { kind: "page", text: true };
  if (ext in FILE_EXT) return { kind: "file", label: FILE_EXT[ext] };
  if (SKIP_EXT.has(ext)) return { kind: "skip" };
  return { kind: "skip" };
}

export function isSearchUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return ["q", "query", "s", "search", "keyword"].some((key) => u.searchParams.has(key));
  } catch {
    return false;
  }
}

export function isAccountPath(pathname: string): boolean {
  return /\/(login|log-in|signin|sign-in|logout|sign-out|cart|checkout)(\/|$)/i.test(pathname);
}
