# Annex

Reads the public pages of a `.gov` or `.mil` website — the pages that site already links, including its sitemap — and marks what is buried, odd, or easy to miss.

Annex does not sign in, guess hidden paths, or bypass a refusal. Marks come from a public rubric on the page text. An optional second reader (Grok) can look at a few excerpts and say whether a page is niche or ordinary.

## Use it

```bash
git clone https://github.com/5mil/annex.git
cd annex
npm install
npm run dev
```

Open the address printed in the terminal (the dev server listens on port 8080).

Paste any public government address, or start from one of the front doors on the page. Choose 8, 14, or 20 pages. Stay on that host, or follow links to other `.gov` and `.mil` sites within the same cap.

**Ask the second reader** needs `XAI_API_KEY` in the environment. Without it, the field marks still work.

```bash
XAI_API_KEY=your_key npm run dev
```

## What a mark means

Control markings left on public pages, draft or “not for release” wording, oversight language, data files, deep addresses, old pages still online, and large dollar figures. Credential-shaped values are redacted.
