import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Loader2, Pin, Square } from "lucide-react";
import { canonicalUrl, policyError } from "@/lib/annex/policy";
import { linkPriority } from "@/lib/annex/rank";
import { FLAG_DEFS } from "@/lib/annex/rubric";
import { critiquePages, inspectPage } from "@/lib/annex/scan.functions";
import type { FileHit, PageRecord, ReaderNote } from "@/lib/annex/types";

const SEEDS = [
  { name: "Office of Government Ethics", hint: "Waivers, legal advisories, staff", url: "https://www.oge.gov/" },
  { name: "National Transportation Safety Board", hint: "Dockets and investigations", url: "https://www.ntsb.gov/" },
  { name: "Chemical Safety Board", hint: "Incident investigations", url: "https://www.csb.gov/" },
  { name: "Government Accountability Office", hint: "Audits past the press release", url: "https://www.gao.gov/" },
  { name: "Oversight.gov", hint: "Inspector general public work", url: "https://www.oversight.gov/" },
  { name: "National Archives", hint: "Record groups, not just the lobby", url: "https://www.archives.gov/" },
  { name: "U.S. Geological Survey", hint: "Science pages and data files", url: "https://www.usgs.gov/" },
  { name: "Congressional Budget Office", hint: "Scores and cost estimates", url: "https://www.cbo.gov/" },
];

const CAPS = [8, 14, 20] as const;

type DeskPage = PageRecord & { reader?: ReaderNote };
type LogLine = { url: string; tone: "read" | "skip"; detail: string };

function interestRank(page: DeskPage): number {
  const reader = page.reader;
  const niche = reader?.obscurity === "niche" ? 8 : 0;
  return page.score + (reader ? reader.interest * 0.35 : 0) + niche;
}

function scoreTone(score: number): string {
  if (score >= 50) return "text-rust";
  if (score >= 18) return "text-forest";
  return "text-muted";
}

function visitKey(url: string): string {
  try {
    const u = new URL(url);
    if (u.pathname.length > 1 && u.pathname.endsWith("/")) u.pathname = u.pathname.slice(0, -1);
    u.hash = "";
    return u.href;
  } catch {
    return url;
  }
}

function prettyUrl(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    return `${host}${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

function obscurityLabel(value: ReaderNote["obscurity"]): string {
  if (value === "niche") return "Likely niche";
  if (value === "mainstream") return "Widely known";
  return "Hard to place";
}

export function Desk() {
  const [url, setUrl] = useState("https://www.oge.gov/");
  const [cap, setCap] = useState<(typeof CAPS)[number]>(8);
  const [crossGov, setCrossGov] = useState(false);
  const [phase, setPhase] = useState<"idle" | "run" | "done">("idle");
  const [status, setStatus] = useState("Pick a site, or paste any public .gov or .mil address.");
  const [error, setError] = useState("");
  const [robots, setRobots] = useState<string | null>(null);
  const [pages, setPages] = useState<DeskPage[]>([]);
  const [files, setFiles] = useState<FileHit[]>([]);
  const [log, setLog] = useState<LogLine[]>([]);
  const [readCount, setReadCount] = useState(0);
  const [pins, setPins] = useState<DeskPage[]>([]);
  const [pinsReady, setPinsReady] = useState(false);
  const [flagFilter, setFlagFilter] = useState<string>("all");
  const [reading, setReading] = useState(false);
  const stopRef = useRef(false);
  const runRef = useRef(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem("annex.pins");
      if (raw) {
        const parsed = JSON.parse(raw) as DeskPage[];
        if (Array.isArray(parsed)) setPins(parsed.slice(0, 30));
      }
    } catch {
      /* keep an empty tray */
    }
    setPinsReady(true);
  }, []);

  useEffect(() => {
    if (!pinsReady) return;
    localStorage.setItem("annex.pins", JSON.stringify(pins));
  }, [pins, pinsReady]);

  const marked = useMemo(
    () =>
      pages
        .filter((page) => page.score > 0 || page.reader)
        .filter((page) => flagFilter === "all" || page.flags.some((flag) => flag.id === flagFilter))
        .sort((a, b) => interestRank(b) - interestRank(a)),
    [pages, flagFilter],
  );
  const quiet = useMemo(() => pages.filter((page) => page.score === 0 && !page.reader), [pages]);
  const flagChoices = useMemo(() => {
    const ids = new Set<string>();
    for (const page of pages) for (const flag of page.flags) ids.add(flag.id);
    return FLAG_DEFS.filter((flag) => ids.has(flag.id));
  }, [pages]);

  async function scan(raw: string) {
    if (runRef.current) return;
    const href = canonicalUrl(raw);
    const problem = href ? policyError(href) : "Use a full web address.";
    if (!href || problem) {
      setError(problem || "Use a full web address.");
      return;
    }
    stopRef.current = false;
    runRef.current = true;
    setError("");
    setPages([]);
    setFiles([]);
    setLog([]);
    setRobots(null);
    setReadCount(0);
    setFlagFilter("all");
    setPhase("run");
    setStatus("Opening that address, then the public links it publishes.");
    const seen = new Set<string>();
    const queue: string[] = [];
    const collected: DeskPage[] = [];
    const fileMap = new Map<string, FileHit>();
    let host = "";
    let reads = 0;
    let attempts = 0;
    const followOthers = crossGov;
    const limit = cap;

    const note = (line: LogLine) => {
      setLog((prev) => [...prev, line].slice(-6));
    };

    const take = async (target: string, mode: "seed" | "follow"): Promise<boolean> => {
      const key = visitKey(target);
      if (seen.has(key)) return false;
      seen.add(key);
      attempts += 1;
      const result = await inspectPage({
        data: { url: target, mode, host, crossGov: followOthers },
      });
      if (!result.ok) {
        note({ url: target, tone: "skip", detail: result.message });
        if (result.robotsNote) setRobots(result.robotsNote);
        return false;
      }
      host = result.host;
      seen.add(visitKey(result.page.url));
      reads += 1;
      setReadCount(reads);
      collected.push(result.page);
      setPages((current) => {
        const readers = new Map(
          current.flatMap((page) => (page.reader ? [[page.url, page.reader] as const] : [])),
        );
        return collected
          .map((page) => (readers.has(page.url) ? { ...page, reader: readers.get(page.url) } : page))
          .sort((a, b) => interestRank(b) - interestRank(a));
      });
      for (const file of result.files) {
        if (!fileMap.has(file.url)) fileMap.set(file.url, file);
      }
      setFiles([...fileMap.values()].slice(0, 24));
      for (const next of result.nextUrls) {
        if (!seen.has(visitKey(next)) && !queue.some((item) => visitKey(item) === visitKey(next))) queue.push(next);
      }
      queue.sort((a, b) => linkPriority(b) - linkPriority(a));
      if (result.robotsNote) setRobots(result.robotsNote);
      note({
        url: result.page.url,
        tone: "read",
        detail: result.page.score > 0 ? `mark ${result.page.score}` : "no mark",
      });
      return true;
    };

    try {
      const opened = await take(href, "seed");
      if (!opened && collected.length === 0) {
        setPhase("done");
        setStatus("Could not read that address.");
        return;
      }
      while (queue.length && reads < limit && attempts < limit * 4 && !stopRef.current) {
        const next = queue.shift();
        if (!next) break;
        setStatus(`Reading public pages · ${reads} of ${limit}`);
        await take(next, "follow");
      }
      setPhase("done");
      const stopped = stopRef.current;
      const markedCount = collected.filter((page) => page.score > 0).length;
      setStatus(
        stopped
          ? `Stopped after ${reads} page${reads === 1 ? "" : "s"}.`
          : `Read ${reads} public page${reads === 1 ? "" : "s"}. ${markedCount} carried a field mark.`,
      );
    } catch (err) {
      setPhase("done");
      setError(err instanceof Error ? err.message : "The scan stopped.");
    } finally {
      runRef.current = false;
    }
  }

  async function askReader() {
    const batch = [...pages].sort((a, b) => interestRank(b) - interestRank(a)).slice(0, 5);
    if (batch.length === 0 || reading) return;
    setReading(true);
    setError("");
    try {
      const result = await critiquePages({
        data: {
          pages: batch.map((page) => ({
            url: page.url,
            title: page.title,
            excerpt: page.excerpt,
            flags: page.flags.map((flag) => flag.label),
          })),
        },
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setPages((current) =>
        current
          .map((page) => {
            const noteFor = result.notes.find((item) => item.url === page.url);
            return noteFor ? { ...page, reader: noteFor } : page;
          })
          .sort((a, b) => interestRank(b) - interestRank(a)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "The second reader did not answer.");
    } finally {
      setReading(false);
    }
  }

  function togglePin(page: DeskPage) {
    setPins((current) => {
      if (current.some((item) => item.url === page.url)) return current.filter((item) => item.url !== page.url);
      return [page, ...current].slice(0, 30);
    });
  }

  const running = phase === "run";
  const progress = Math.min(100, Math.round((readCount / cap) * 100));

  return (
    <div className="min-h-screen bg-paper text-ink">
      <header className="bg-forest text-paper">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-5 sm:px-6">
          <p className="text-xs font-semibold tracking-widest uppercase">Public web · .gov and .mil</p>
          <h1 className="font-display text-4xl leading-tight">Annex</h1>
          <p className="max-w-2xl text-base leading-relaxed">
            Reads the public pages of a government website — the ones that site already links, including the long
            tail in its sitemap — and marks what is buried, odd, or easy to miss.
          </p>
        </div>
      </header>

      <div className="mx-auto grid max-w-6xl gap-6 px-4 py-6 sm:px-6 lg:grid-cols-3">
        <aside className="flex flex-col gap-5 lg:col-span-1">
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void scan(url);
            }}
          >
            <label htmlFor="site" className="text-sm font-semibold">
              Government website
            </label>
            <input
              id="site"
              name="site"
              type="url"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://www.oge.gov/"
              className="min-h-11 rounded-md border border-line bg-card px-3 text-base text-ink"
            />
            <div className="flex flex-wrap gap-2" role="group" aria-label="How many pages to read">
              {CAPS.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={cap === option}
                  onClick={() => setCap(option)}
                  className={
                    cap === option
                      ? "min-h-11 rounded-md bg-forest px-3 text-sm font-semibold text-paper"
                      : "min-h-11 rounded-md border border-line bg-card px-3 text-sm font-semibold text-ink"
                  }
                >
                  {option} pages
                </button>
              ))}
            </div>
            <button
              type="button"
              aria-pressed={!crossGov}
              onClick={() => setCrossGov((value) => !value)}
              className="min-h-11 rounded-md border border-line bg-card px-3 text-left text-sm"
            >
              <span className="block font-semibold">{crossGov ? "Following other .gov and .mil links" : "Staying on this host"}</span>
              <span className="block text-muted">
                {crossGov
                  ? "Still only public addresses, and still inside the page cap."
                  : "Does not hop to a different agency unless you turn this off."}
              </span>
            </button>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={running}
                className="min-h-11 flex-1 rounded-md bg-forest px-4 text-sm font-semibold text-paper disabled:opacity-60"
              >
                {running ? "Scanning…" : "Scan public pages"}
              </button>
              {running ? (
                <button
                  type="button"
                  onClick={() => {
                    stopRef.current = true;
                  }}
                  className="inline-flex min-h-11 items-center gap-2 rounded-md border border-line bg-card px-3 text-sm font-semibold"
                >
                  <Square className="size-4" aria-hidden="true" />
                  Stop
                </button>
              ) : null}
            </div>
          </form>

          <p className="text-sm leading-relaxed text-muted" aria-live="polite">
            {status}
          </p>
          {running ? (
            <div className="h-1 overflow-hidden rounded-sm bg-paper-deep" aria-hidden="true">
              <div className="h-full bg-forest" style={{ width: `${progress}%` }} />
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm leading-relaxed text-rust">
              {error}
            </p>
          ) : null}
          {robots ? <p className="text-sm leading-relaxed text-muted">{robots}</p> : null}

          <section>
            <h2 className="font-display text-xl leading-tight">Start from a public front door</h2>
            <ul className="mt-2 flex flex-col gap-2">
              {SEEDS.map((seed) => (
                <li key={seed.url}>
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => {
                      setUrl(seed.url);
                      void scan(seed.url);
                    }}
                    className="w-full min-h-11 rounded-md border border-line bg-card px-3 py-2 text-left disabled:opacity-60"
                  >
                    <span className="block font-semibold">{seed.name}</span>
                    <span className="block text-sm text-muted">{seed.hint}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </aside>

        <div className="flex min-w-0 flex-col gap-5 lg:col-span-2">
          <details className="rounded-lg border border-line bg-card p-4">
            <summary className="min-h-11 cursor-pointer font-display text-xl leading-tight">Field marks</summary>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              Annex’s own marks, applied to text a browser can already open. Not flags from an internal government
              system. Annex does not sign in, guess hidden paths, or bypass a refusal.
            </p>
            <ul className="mt-3 flex flex-col gap-2">
              {FLAG_DEFS.map((flag) => (
                <li key={flag.id}>
                  <p className="text-sm font-semibold">{flag.label}</p>
                  <p className="text-sm leading-relaxed text-muted">{flag.detail}</p>
                </li>
              ))}
            </ul>
          </details>

          {log.length > 0 ? (
            <ol className="flex flex-col gap-1 text-sm" aria-label="Pages touched">
              {log.map((line, index) => (
                <li key={`${line.url}-${index}`} className="flex min-w-0 gap-2">
                  <span className={line.tone === "read" ? "shrink-0 font-semibold text-forest" : "shrink-0 text-muted"}>
                    {line.tone === "read" ? "Read" : "Skip"}
                  </span>
                  <span className="min-w-0 break-all text-muted">{prettyUrl(line.url)}</span>
                  <span className="shrink-0 tabular-nums text-ink">{line.detail}</span>
                </li>
              ))}
            </ol>
          ) : null}

          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="font-display text-2xl leading-tight">Marked in the open</h2>
              <p className="text-sm text-muted">
                {pages.length === 0
                  ? "Nothing read yet. A scan stays inside the cap you set."
                  : `${marked.length} marked · ${quiet.length} quiet`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void askReader()}
              disabled={pages.length === 0 || running || reading}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-forest bg-forest-soft px-4 text-sm font-semibold text-forest disabled:opacity-60"
            >
              {reading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              {reading ? "Reading…" : "Ask the second reader"}
            </button>
          </div>
          <p className="text-sm leading-relaxed text-muted">
            The second reader is Grok, looking only at excerpts Annex already fetched. One click, up to five pages.
            It can say a page is ordinary.
          </p>

          {flagChoices.length > 0 ? (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by mark">
              <button
                type="button"
                aria-pressed={flagFilter === "all"}
                onClick={() => setFlagFilter("all")}
                className={
                  flagFilter === "all"
                    ? "min-h-11 rounded-md bg-ink px-3 text-sm font-semibold text-paper"
                    : "min-h-11 rounded-md border border-line bg-card px-3 text-sm font-semibold"
                }
              >
                All marks
              </button>
              {flagChoices.map((flag) => (
                <button
                  key={flag.id}
                  type="button"
                  aria-pressed={flagFilter === flag.id}
                  onClick={() => setFlagFilter(flag.id)}
                  className={
                    flagFilter === flag.id
                      ? "min-h-11 rounded-md bg-rust px-3 text-sm font-semibold text-paper"
                      : "min-h-11 rounded-md border border-line bg-rust-soft px-3 text-sm font-semibold text-rust"
                  }
                >
                  {flag.label}
                </button>
              ))}
            </div>
          ) : null}

          {pages.length > 0 && marked.length === 0 ? (
            <p className="rounded-lg border border-line bg-card p-4 text-sm leading-relaxed">
              These pages are public and ordinary under the rubric. Try a deeper office, raise the page cap, or ask
              the second reader.
            </p>
          ) : null}

          <ul className="flex flex-col gap-3">
            {marked.map((page) => {
              const pinned = pins.some((item) => item.url === page.url);
              return (
                <li key={page.url}>
                  <article className="rounded-lg border border-line bg-card p-4">
                    <div className="flex items-start gap-3">
                      <p className={`font-display text-3xl tabular-nums leading-none ${scoreTone(page.score)}`}>
                        {page.score}
                      </p>
                      <div className="min-w-0 flex-1">
                        <h3 className="font-display text-xl leading-tight">{page.title || "Untitled page"}</h3>
                        <p className="mt-1 break-all text-sm text-muted">{prettyUrl(page.url)}</p>
                        {page.flags.length > 0 ? (
                          <ul className="mt-2 flex flex-wrap gap-2">
                            {page.flags.map((flag) => (
                              <li
                                key={flag.id}
                                className="rounded-sm bg-rust-soft px-2 py-1 text-xs font-semibold text-rust"
                              >
                                {flag.label}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {page.reader ? (
                          <div className="mt-3 rounded-md bg-forest-soft px-3 py-2">
                            <p className="text-xs font-semibold tracking-wide text-forest uppercase">
                              Second reader · {obscurityLabel(page.reader.obscurity)} · {page.reader.interest}
                            </p>
                            <p className="mt-1 font-display text-lg leading-snug">{page.reader.verdict}</p>
                            {page.reader.why ? (
                              <p className="mt-1 text-sm leading-relaxed text-ink">{page.reader.why}</p>
                            ) : null}
                          </div>
                        ) : null}
                        <p className="mt-3 text-sm leading-relaxed">{page.excerpt}</p>
                        {page.reasons.length > 0 ? (
                          <ul className="mt-2 flex flex-col gap-1 text-sm text-muted">
                            {page.reasons.map((reason) => (
                              <li key={reason}>{reason}</li>
                            ))}
                          </ul>
                        ) : null}
                        <div className="mt-3 flex flex-wrap gap-2">
                          <a
                            href={page.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex min-h-11 items-center gap-2 rounded-md bg-forest px-3 text-sm font-semibold text-paper"
                          >
                            Open page
                            <ExternalLink className="size-4" aria-hidden="true" />
                          </a>
                          <button
                            type="button"
                            onClick={() => togglePin(page)}
                            className="inline-flex min-h-11 items-center gap-2 rounded-md border border-line px-3 text-sm font-semibold"
                          >
                            <Pin className="size-4" aria-hidden="true" />
                            {pinned ? "Unpin" : "Pin"}
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                </li>
              );
            })}
          </ul>

          {quiet.length > 0 ? (
            <details className="rounded-lg border border-line bg-card p-4">
              <summary className="min-h-11 cursor-pointer text-sm font-semibold">
                Quiet pages ({quiet.length}) — read, no field mark
              </summary>
              <ul className="mt-2 flex flex-col gap-2">
                {quiet.map((page) => (
                  <li key={page.url} className="min-w-0">
                    <a href={page.url} target="_blank" rel="noreferrer" className="break-all text-sm text-forest">
                      {page.title || prettyUrl(page.url)}
                    </a>
                    <p className="break-all text-sm text-muted">{prettyUrl(page.url)}</p>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          {files.length > 0 ? (
            <details className="rounded-lg border border-line bg-card p-4">
              <summary className="min-h-11 cursor-pointer text-sm font-semibold">
                Files linked in public ({files.length}) — not downloaded
              </summary>
              <p className="mt-1 text-sm text-muted">
                Named because a public page pointed at them. Annex did not fetch the file.
              </p>
              <ul className="mt-2 flex flex-col gap-2">
                {files.map((file) => (
                  <li key={file.url} className="min-w-0">
                    <a href={file.url} target="_blank" rel="noreferrer" className="break-all text-sm text-forest">
                      {file.kind} · {file.label || prettyUrl(file.url)}
                    </a>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          {pins.length > 0 ? (
            <section>
              <h2 className="font-display text-xl leading-tight">Pinned on this browser</h2>
              <ul className="mt-2 flex flex-col gap-2">
                {pins.map((page) => (
                  <li key={page.url} className="flex min-w-0 items-start justify-between gap-3 rounded-md border border-line bg-card px-3 py-2">
                    <a href={page.url} target="_blank" rel="noreferrer" className="min-w-0 break-all text-sm font-semibold text-forest">
                      {page.title || prettyUrl(page.url)}
                    </a>
                    <button
                      type="button"
                      onClick={() => togglePin(page)}
                      className="inline-flex min-h-11 shrink-0 items-center text-sm font-semibold"
                    >
                      Unpin
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
