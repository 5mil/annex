/** Field marks: a public rubric. Not an internal government system. */

export type FlagId =
  | "marking"
  | "credential"
  | "draft"
  | "oversight"
  | "index"
  | "test"
  | "file"
  | "money"
  | "roster"
  | "clock"
  | "buried"
  | "stale"
  | "oddity";

export type FlagHit = { id: FlagId; label: string };

export const FLAG_DEFS: { id: FlagId; label: string; detail: string }[] = [
  {
    id: "marking",
    label: "Control marking",
    detail: "A page the public can open still carries a marking such as CUI, FOUO, or “official use only.”",
  },
  {
    id: "credential",
    label: "Credential-shaped",
    detail: "A password or key assignment is in the text. Annex redacts the value and does not repeat it.",
  },
  {
    id: "draft",
    label: "Draft voice",
    detail: "Wording that says the text was pre-decisional, internal, or not meant for release.",
  },
  {
    id: "oversight",
    label: "Oversight language",
    detail:
      "Audit vocabulary in the open: material weakness, significant deficiency, questioned costs, whistleblower, inspector general.",
  },
  {
    id: "index",
    label: "Open index",
    detail: "A directory listing rather than a written page.",
  },
  {
    id: "test",
    label: "Leftover page",
    detail: "Test scaffolding, a default server page, or unfinished copy left on a public host.",
  },
  {
    id: "file",
    label: "Data file",
    detail: "A CSV, JSON, XML, or text dump served as the page itself.",
  },
  {
    id: "money",
    label: "Large sum",
    detail: "A figure of at least a million dollars, written into ordinary page text.",
  },
  {
    id: "roster",
    label: "People list",
    detail: "A dense public roster of phone numbers.",
  },
  {
    id: "clock",
    label: "Clock running",
    detail: "A comment deadline, effective date, or sunset named in the body.",
  },
  {
    id: "buried",
    label: "Buried path",
    detail: "A deep address: public, but not something the front door features.",
  },
  {
    id: "stale",
    label: "Old and still up",
    detail: "A copyright or updated year of 2016 or earlier, on a page that still answers.",
  },
  {
    id: "oddity",
    label: "Uneven page",
    detail: "Very short, very long, or a wall of figures rather than an article.",
  },
];

const LABELS = Object.fromEntries(FLAG_DEFS.map((flag) => [flag.id, flag.label])) as Record<
  FlagId,
  string
>;

export type ScoreInput = {
  url: string;
  title: string;
  text: string;
  kind: "html" | "text";
};

export type ScoreResult = {
  score: number;
  flags: FlagHit[];
  reasons: string[];
  excerpt: string;
};

type Hit = { id: FlagId; weight: number; reason: string; index: number };

function redact(value: string): string {
  return value
    .replace(
      /\b(api[_-]?key|client[_-]?secret|secret|password|passwd|token|authorization)\b(\s*[:=]\s*)(\S+)/gi,
      "$1$2[redacted]",
    )
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted]");
}

function moneyValue(text: string): { value: number; index: number } | null {
  const re =
    /(?:\$|USD\s?)\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?:\s?(billion|million))?/gi;
  let best: { value: number; index: number } | null = null;
  for (const match of text.matchAll(re)) {
    let n = Number(match[1].replace(/,/g, ""));
    if (!Number.isFinite(n)) continue;
    const word = match[2]?.toLowerCase();
    if (word === "billion") n *= 1_000_000_000;
    else if (word === "million") n *= 1_000_000;
    else if (n < 1_000_000) continue;
    if (!best || n > best.value) best = { value: n, index: match.index ?? 0 };
  }
  return best;
}

function formatMoney(value: number): string {
  if (value >= 1_000_000_000) {
    const n = value / 1_000_000_000;
    return `$${n >= 10 ? Math.round(n) : n.toFixed(1)} billion`;
  }
  const n = value / 1_000_000;
  return `$${n >= 10 ? Math.round(n) : n.toFixed(1)} million`;
}

function excerptAround(text: string, index: number): string {
  const start = Math.max(0, index - 90);
  let slice = text.slice(start, start + 440).trim();
  if (start > 0) slice = `…${slice}`;
  if (start + 440 < text.length) slice = `${slice}…`;
  return redact(slice);
}

export function scoreDocument(input: ScoreInput): ScoreResult {
  const text = input.text.replace(/\s+/g, " ").trim();
  const title = input.title.replace(/\s+/g, " ").trim();
  const blob = `${title}. ${text}`;
  const hits: Hit[] = [];

  const add = (id: FlagId, weight: number, reason: string, index: number) => {
    const prev = hits.find((hit) => hit.id === id);
    if (!prev || weight > prev.weight) {
      if (prev) {
        prev.weight = weight;
        prev.reason = reason;
        prev.index = index;
      } else {
        hits.push({ id, weight, reason, index });
      }
    }
  };

  const find = (re: RegExp) => {
    const match = re.exec(blob);
    return match ? { index: match.index ?? 0, text: match[0] } : null;
  };

  const marking = find(
    /\b(FOUO|CUI|SBU|LES|NOFORN|for official use only|controlled unclassified|sensitive but unclassified|law enforcement sensitive)\b/,
  );
  if (marking) {
    add("marking", 34, `The public text still carries the marking “${marking.text}.”`, marking.index);
  }

  const credential = find(
    /\b(api[_-]?key|client[_-]?secret|secret|password|passwd|token)\b\s*[:=]\s*\S+/i,
  );
  if (credential) {
    add(
      "credential",
      40,
      "A credential-shaped assignment is on the page. The value is not shown.",
      credential.index,
    );
  }

  const strongDraft = find(
    /\b(pre-decisional|predecisional|deliberative process|not for public release|do not (?:distribute|disseminate|cite|release)|internal use only|for internal (?:use|review))\b/i,
  );
  const softDraft = find(/\bdraft(?:\s+(?:report|memo|memorandum|document|version|eis))?\b/i);
  if (strongDraft) {
    add("draft", 28, "The wording says this was internal, deliberative, or not for release.", strongDraft.index);
  } else if (softDraft) {
    add("draft", 12, "The page talks about itself as a draft, in public.", softDraft.index);
  }

  const oversight = find(
    /\b(inspector general|management challenges?|material weakness(?:es)?|significant deficienc(?:y|ies)|improper payments?|questioned costs?|whistleblowers?)\b/i,
  );
  if (oversight) {
    add(
      "oversight",
      18,
      `Oversight language in the open: “${oversight.text.toLowerCase()}.”`,
      oversight.index,
    );
  }

  const index = find(/\b(index of \/|parent directory|directory listing)\b/i);
  if (index) add("index", 24, "This looks like an open directory listing.", index.index);

  const test = find(
    /\b(phpinfo\(\)|under construction|lorem ipsum|this is a test page|apache2 ubuntu default|coming soon)\b/i,
  );
  if (test) add("test", 22, "This looks like a leftover test or placeholder page.", test.index);

  if (input.kind === "text") {
    add("file", 16, "The address serves a data or text file, not a story page.", 0);
  }

  const money = moneyValue(blob);
  if (money) {
    const weight = money.value >= 100_000_000 ? 22 : 15;
    add("money", weight, `Names a figure around ${formatMoney(money.value)}.`, money.index);
  }

  const phones = blob.match(/\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}/g) ?? [];
  if (phones.length >= 5) {
    const indexOfPhone = blob.indexOf(phones[0] ?? "");
    add("roster", 12, `Lists at least ${phones.length} phone numbers in public.`, indexOfPhone);
  }

  const clock = find(
    /\b(comments? (?:are )?due|comment period|must be received (?:on or )?before|effective (?:on|date)|sunset(?:s| date)?|written comments)\b/i,
  );
  if (clock) add("clock", 10, "A deadline, effective date, or sunset is written into the page.", clock.index);

  let depth = 0;
  try {
    depth = new URL(input.url).pathname.split("/").filter(Boolean).length;
  } catch {
    depth = 0;
  }
  if (depth >= 4) add("buried", 14, `The address is ${depth} folders deep.`, 0);
  else if (depth === 3) add("buried", 8, "The address sits three folders down from the host root.", 0);

  const stale = find(
    /(?:©|copyright|\bupdated\b|\brevised\b|\bposted\b)[^\d]{0,24}(19\d{2}|200\d|201[0-6])\b/i,
  );
  if (stale) add("stale", 10, `Still online with an old marker (${stale.text}).`, stale.index);

  const digits = (blob.match(/\d/g) ?? []).length;
  const ratio = digits / Math.max(blob.length, 1);
  if (blob.length > 12_000) add("oddity", 8, "Unusually long for a single public page.", 0);
  else if (ratio > 0.2 && blob.length > 500) {
    add("oddity", 8, "More figures than sentences — closer to a table than an article.", 0);
  } else if (input.kind === "html" && blob.length >= 80 && blob.length < 260) {
    add("oddity", 6, "Very little prose once the menu is set aside.", 0);
  }

  hits.sort((a, b) => b.weight - a.weight);
  const score = Math.min(100, hits.reduce((sum, hit) => sum + hit.weight, 0));
  const top = hits.slice(0, 4);
  const focus = top.find((hit) => hit.index > 0)?.index ?? 0;

  return {
    score,
    flags: top.map((hit) => ({ id: hit.id, label: LABELS[hit.id] })),
    reasons: top.map((hit) => hit.reason),
    excerpt: excerptAround(text || title || "No readable text.", focus),
  };
}
