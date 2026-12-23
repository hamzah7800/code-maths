# Koma universal library: provider and format contract

This document describes what Koma actually supports. A catalogue hit is not proof that a complete readable file exists.

## Book discovery and reading

| Provider | Discovery | In-app full text | What Koma exposes |
|---|---:|---:|---|
| Project Gutenberg official OPDS | Yes | Yes, when the official book record advertises an EPUB acquisition link | Complete EPUB fetched only from the official Gutenberg OPDS acquisition URL |
| Open Library | Yes | No general full-text proxy | Metadata and official work/edition link |
| Standard Ebooks | Public new-release Atom feed | Not claimed by this integration | Matching public feed records and official title link |
| Internet Archive | Yes | Not claimed by search metadata alone | Catalogue record and official item page; lending/access must be checked there |
| Google Books | Optional API key | Not claimed automatically | Metadata only inside Koma; no external link button |
| Hardcover | Optional API key | No | Metadata only |
| Comic Vine | Optional API key | No | Optional comic metadata enrichment; never opens externally |

Project Gutenberg's OPDS catalogue is designed for ebook-reader clients. Koma no longer depends on Gutendex, which returned a Cloudflare 403 challenge from the deployed function. Koma does not bypass that challenge. Project Gutenberg states its works are public domain in the United States; copyright status can differ in the reader's country, so users must check local rights before downloading. Standard Ebooks' all-books OPDS feed may require Patrons Circle access; Koma currently uses only its public new-releases Atom feed. Internet Archive items may be public, borrowable, restricted, or unavailable; the item page is authoritative. Open Library APIs are used for low-volume human search and should be cached, not bulk harvested.

## Manga and comics

- MangaDex: catalogue, chapter metadata, and hosted pages only after page verification.
- AniList, Kitsu, Tenrai/Jikan, MyAnimeList, MangaBaka, MangaUpdates, Comic Vine: discovery/metadata and fallback enrichment, not page hosting. AniList is preferred; MangaBaka is the first safe catalogue fallback when AniList returns nothing.
- Comick: off by default. Koma does not call it and never shows its upstream challenge to users; the legacy `COMICK_CHAPTERS_ENABLED` variable is ignored. Enabling the optional adapter requires the new explicit `KOMA_ENABLE_COMICK=true` switch (or per-title `COMICK_APPROVED_HIDS`).
- Consumet: disabled unless the owner configures an HTTPS self-hosted server and explicit provider/image-host allowlists.
- Koma is in-app only: publisher-only records are hidden from reading and book cards never open external websites. Catalogue-only books stay visible as unavailable in Koma.

## Local import formats

| Format | Status | Reader |
|---|---|---|
| EPUB | Supported | EPUB.js |
| PDF | Supported | Browser PDF viewer |
| CBZ / ZIP image archive | Supported | Koma image reader |
| CBR | Local-PC conversion route only | Convert to ZIP/CBZ before static-host import |
| TXT / Markdown | Supported as plain text | Safe text view |
| HTML / HTM | Supported as extracted text; scripts and active embeds removed | Safe text view |
| FB2 / DOCX | Supported as extracted text | Safe text view |
| MOBI / AZW / AZW3 | Not supported directly in browser | Convert a legally obtained copy to EPUB first |

## Source adapter rules

Every provider must declare its capabilities separately:
- `metadata`: title/author/cover information is searchable.
- `externalUrl`: official provider page, if one exists.
- `readableContent`: a complete in-app reader payload is actually available.
- `downloadable`: a complete file can be downloaded through an approved route.
- `offline`: a downloaded/imported file has been stored locally.

Never infer `readableContent`, `downloadable`, or `offline` from a catalogue result. Test the real response and file type before enabling those actions.

## Verification

Run `npm run test:netlify` for API route, provider mock, frontend syntax, import, reader and cache regression checks. Mocked tests prove adapter behavior against controlled responses, not live provider availability. Use Settings → Source health and diagnostics for live upstream checks.
