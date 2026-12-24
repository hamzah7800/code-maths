# Koma manga and manhwa provider contract

Koma is a manga and manhwa reader. It no longer includes a Books & novels page, EPUB/PDF imports or book catalogue routes.

## Reading sources

| Source | Discovery | Chapters | In-app pages | Notes |
|---|---:|---:|---:|---|
| MangaFire | Yes | Yes | Yes | Signed API with server-side keys; primary reading source |
| 1Manga | Yes | Yes | Yes | HTML catalogue, chapter list and page images |
| Asura Scans | Yes | Yes | Yes | Public JSON API; premium/locked chapters are filtered out |
| MangaKatana | Yes | Yes | Yes | Challenge-free live source; chapter lists include One Piece, Boruto and Solo Leveling |
| MangaRead | Yes | Yes | Yes | WordPress catalogue; complete chapter lists for One Piece, Solo Leveling and Boruto (`solo-leveling-manhwa`) |
| MangaPill | Yes | Yes | Yes | Challenge-free live source with full chapter lists; image CDN needs the MangaPill referer |
| MangaDex | Yes | Yes | Yes, after page verification | Fallback reading source |
| Consumet | Optional | Optional | Optional | Self-hosted HTTPS server only |
| Comick | Off by default | No | No | Turned off because its upstream blocks Koma requests |

## Metadata and catalogue fallbacks

- AniList is the preferred catalogue. MangaFire, 1Manga, Asura Scans, MangaKatana, MangaRead and MangaPill results are added even when AniList has no match.
- MangaFire and 1Manga are blocked from Netlify's servers by Cloudflare challenges. They still work on local/residential connections; hosted Koma skips calling them and uses MangaKatana, MangaRead, MangaPill and Asura Scans.
- MangaRead and MangaPill results skip novels and manhua so Koma keeps only manga and manhwa.
- MangaBaka, Kitsu, Tenrai/Jikan, MyAnimeList and MangaUpdates enrich titles, covers, scores and aliases. They do not host pages.
- Koma keeps safe Japanese manga and Korean manhwa only. Adult, novel, fan-coloured and blocked terms are filtered out.
- Koma is in-app only: reading never opens another website, and publisher-only/external rows are hidden from the chapter list.

## Chapter loading order

1. MangaKatana
2. MangaRead
3. MangaPill
4. Asura Scans
5. MangaFire (local/home connections only)
6. 1Manga (local/home connections only)
7. MangaDex
8. Optional self-hosted Consumet

The UI reads `sourceIds` from merged search results first, then searches by title with a strict title-match score. Chapter lists from all working sources are merged by chapter number in this order, so gaps in one source are filled by the next one (for example Boruto chapters 81-85 from MangaRead and extra fractional One Piece chapters from MangaPill). Duplicate-number rows from other sources are kept as hidden fallbacks. If a chapter fails to open, Koma retries the same chapter number from another loaded source before showing an error. A chapter opens when its page manifest is returned; the first page is fetched through the fixed `source-page` route before the reader is shown.

## Local import formats

| Format | Status | Reader |
|---|---|---|
| CBZ / ZIP image archive | Supported | Koma image reader |
| CBR | Local-PC conversion route only | Convert to ZIP/CBZ before static-host import |
| EPUB / PDF / TXT / other book formats | Removed | Not supported |

## Source adapter rules

Every provider declares its capabilities separately:
- `metadata`: title/author/cover information is searchable.
- `readableContent`: a complete in-app reader payload is actually available.
- `downloadable`: a complete chapter archive can be downloaded through an approved route.
- `offline`: a chapter or opened page has been stored locally.

Never infer `readableContent` from a catalogue result. Page images are validated before chapters become readable or downloadable.

## Verification

Run `npm run test:netlify` for API route, mocked MangaFire/1Manga/Asura Scans/MangaKatana/MangaRead/MangaPill, frontend syntax, reader and cache regression checks. Mocked tests prove adapter behavior against controlled responses, not live provider availability. Use Settings → Source health and diagnostics for live checks.
