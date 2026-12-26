# Gomoku — source record

- Upstream repository: https://github.com/clucle/omok
- Pinned commit: `22687b6cd7c51b071f08676e5542cfada17bb6da`
- License: MIT (see `LICENSE` in this folder)
- Hosting: all files are copied into this repository and served locally. No build step, CDN script, API key or external runtime dependency is required.

## Local integration changes

Copied the static game unchanged and added viewport metadata.

## Verification

Loaded from the local static server under `/games/gomoku/` and exercised in headless Chromium with Playwright (menu or start action, gameplay input, and screenshot review). No uncaught game errors remained after the recorded fix; see the 8.0 final report for per-game details.
