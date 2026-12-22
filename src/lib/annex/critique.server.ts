import type { CritiqueInput, CritiqueResult, ReaderNote } from "./types";

const calls: number[] = [];

function allowCall(): boolean {
  const now = Date.now();
  while (calls.length && now - calls[0] > 10 * 60_000) calls.shift();
  if (calls.length >= 12) return false;
  calls.push(now);
  return true;
}

function asText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && "text" in part) return String((part as { text: unknown }).text);
      return "";
    })
    .join("");
}

function clampInterest(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function obscurity(value: unknown): ReaderNote["obscurity"] {
  if (value === "niche" || value === "mainstream" || value === "unclear") return value;
  return "unclear";
}

export async function runCritique(input: CritiqueInput): Promise<CritiqueResult> {
  const apiKey = process.env.XAI_API_KEY;
  if (!apiKey) return { ok: false, message: "The second reader is not available in this environment." };
  if (!allowCall()) return { ok: false, message: "The second reader is pausing so it is not called in a loop. Try again shortly." };

  const pages = input.pages.slice(0, 5).map((page) => ({
    url: page.url.slice(0, 500),
    title: page.title.slice(0, 300),
    excerpt: page.excerpt.slice(0, 900),
    flags: page.flags.slice(0, 8),
  }));

  const prompt = `You are a second reader for Annex, a tool that only opens pages already public on U.S. government websites (.gov and .mil).

You do not have access to non-public systems. Do not claim a page is secret, leaked, classified, or from an internal system. If the excerpt is ordinary, say so. Do not invent facts that are not in the excerpt. Do not repeat passwords, keys, or tokens.

For each page, judge whether a general reader would be unlikely to have seen it, and whether the public text is anomalous, unusually specific, or civically interesting.

Return only JSON:
{"notes":[{"url":"","interest":0,"obscurity":"niche|mainstream|unclear","verdict":"one sentence","why":"two sentences at most","marks":["short label"]}]}

interest is 0-100. obscurity is niche when the page is the sort of public page almost nobody cites, mainstream when it is the kind of page news already covers, unclear when you cannot tell.
marks are your own short labels, at most 3.

Pages:
${JSON.stringify(pages)}`;

  let response: Response;
  try {
    response = await fetch("https://api.x.ai/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "grok-4.5",
        temperature: 0.2,
        max_tokens: 900,
        messages: [{ role: "user", content: prompt }],
      }),
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    return { ok: false, message: "The second reader did not answer in time." };
  }

  if (!response.ok) return { ok: false, message: `The second reader failed (${response.status}).` };

  const body = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
  const text = asText(body.choices?.[0]?.message?.content);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return { ok: false, message: "The second reader did not answer in a usable way." };

  let parsed: { notes?: unknown };
  try {
    parsed = JSON.parse(text.slice(start, end + 1)) as { notes?: unknown };
  } catch {
    return { ok: false, message: "The second reader did not answer in a usable way." };
  }
  if (!Array.isArray(parsed.notes)) return { ok: false, message: "The second reader did not answer in a usable way." };

  const notes: ReaderNote[] = parsed.notes.slice(0, 5).flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    const url = typeof row.url === "string" ? row.url : "";
    if (!url) return [];
    const marks = Array.isArray(row.marks) ? row.marks.filter((mark) => typeof mark === "string").slice(0, 3) : [];
    return [
      {
        url,
        interest: clampInterest(row.interest),
        obscurity: obscurity(row.obscurity),
        verdict: typeof row.verdict === "string" ? row.verdict.slice(0, 280) : "",
        why: typeof row.why === "string" ? row.why.slice(0, 500) : "",
        marks: marks.map((mark) => mark.slice(0, 40)),
      },
    ];
  });

  if (notes.length === 0) return { ok: false, message: "The second reader had nothing to add." };
  return { ok: true, notes };
}
