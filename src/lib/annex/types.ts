import type { FlagHit } from "./rubric";

export type PageRecord = {
  url: string;
  title: string;
  excerpt: string;
  kind: "html" | "text";
  status: number;
  score: number;
  flags: FlagHit[];
  reasons: string[];
  textLength: number;
};

export type FileHit = {
  url: string;
  label: string;
  kind: string;
};

export type SkipReason = "policy" | "robots" | "type" | "error" | "limit" | "bot";

export type InspectInput = {
  url: string;
  mode: "seed" | "follow";
  host: string;
  crossGov: boolean;
};

export type InspectResult =
  | {
      ok: true;
      page: PageRecord;
      files: FileHit[];
      nextUrls: string[];
      host: string;
      robotsNote: string | null;
    }
  | {
      ok: false;
      url: string;
      skipped: SkipReason;
      message: string;
      robotsNote: string | null;
    };

export type ReaderNote = {
  url: string;
  interest: number;
  obscurity: "niche" | "mainstream" | "unclear";
  verdict: string;
  why: string;
  marks: string[];
};

export type CritiqueInput = {
  pages: { url: string; title: string; excerpt: string; flags: string[] }[];
};

export type CritiqueResult = { ok: true; notes: ReaderNote[] } | { ok: false; message: string };
