# Word Pluck — source record

- Upstream repository: https://github.com/knadh/wordpluck
- Pinned commit: `3fc5e18ccd2aeb982cfb5d91eef2ac7f8f4a7aca`
- License: MIT (see `LICENSE` in this folder)
- Hosting: all files are copied into this repository and served locally. No build step, CDN script, API key or external runtime dependency is required.

## Local integration changes

Copied the complete static site unchanged.

## Verification

Loaded from the local static server under `/games/wordpluck/` and exercised in headless Chromium with Playwright (menu or start action, gameplay input, and screenshot review). No uncaught game errors remained after the recorded fix; see the 8.0 final report for per-game details.
