# Astray — source record

- Upstream repository: https://github.com/wwwtyro/Astray
- Pinned commit: `d3c4f61f2cbbe35752fbfa205f85a41d7f9fe0f0`
- License: Unlicense (public domain) (see `License.md` in this folder)
- Hosting: all files are copied into this repository and served locally. No build step, CDN script, API key or external runtime dependency is required.

## Local integration changes

Copied the complete static WebGL game. Changed texture paths from root-relative to document-relative so the game works under /games/astray/.

## Verification

Loaded from the local static server under `/games/astray/` and exercised in headless Chromium with Playwright (menu or start action, gameplay input, and screenshot review). No uncaught game errors remained after the recorded fix; see the 8.0 final report for per-game details.
