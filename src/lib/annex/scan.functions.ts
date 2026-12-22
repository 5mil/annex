import { createServerFn } from "@tanstack/react-start";
import type { CritiqueInput, CritiqueResult, InspectInput, InspectResult } from "./types";

function asRecord(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object") throw new Error("Missing input.");
  return input as Record<string, unknown>;
}

export const inspectPage = createServerFn({ method: "POST" })
  .validator((input: unknown): InspectInput => {
    const row = asRecord(input);
    if (typeof row.url !== "string" || row.url.length > 2000) throw new Error("Give a government web address.");
    if (row.mode !== "seed" && row.mode !== "follow") throw new Error("Bad request.");
    if (typeof row.host !== "string" || row.host.length > 253) throw new Error("Bad request.");
    if (typeof row.crossGov !== "boolean") throw new Error("Bad request.");
    return { url: row.url, mode: row.mode, host: row.host, crossGov: row.crossGov };
  })
  .handler(async ({ data }): Promise<InspectResult> => {
    const { runInspect } = await import("./inspect.server");
    return runInspect(data);
  });

export const critiquePages = createServerFn({ method: "POST" })
  .validator((input: unknown): CritiqueInput => {
    const row = asRecord(input);
    if (!Array.isArray(row.pages) || row.pages.length === 0 || row.pages.length > 5) {
      throw new Error("Send one to five pages.");
    }
    return {
      pages: row.pages.map((page) => {
        const item = asRecord(page);
        if (typeof item.url !== "string" || typeof item.title !== "string" || typeof item.excerpt !== "string") {
          throw new Error("Bad page.");
        }
        const flags = Array.isArray(item.flags) ? item.flags.filter((flag) => typeof flag === "string") : [];
        return {
          url: item.url.slice(0, 500),
          title: item.title.slice(0, 300),
          excerpt: item.excerpt.slice(0, 1000),
          flags: flags.slice(0, 8).map((flag) => flag.slice(0, 48)),
        };
      }),
    };
  })
  .handler(async ({ data }): Promise<CritiqueResult> => {
    const { runCritique } = await import("./critique.server");
    return runCritique(data);
  });
