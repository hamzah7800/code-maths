# Pixel Leap — source record

- Upstream repository: https://github.com/chenjunquan798/pixel-leap
- Pinned commit: `d824cb1b905b543e2a102eed3e4d635d90826ff3`
- License: MIT (see `LICENSE` in this folder)
- Hosting: all files are copied into this repository and served locally. No build step, CDN script, API key or external runtime dependency is required.

## Local integration changes

Copied the complete static PWA. Its optional service worker is scoped to games/pixel-leap/ only.

## Verification

Loaded from the local static server under `/games/pixel-leap/` and exercised in headless Chromium with Playwright (menu or start action, gameplay input, and screenshot review). No uncaught game errors remained after the recorded fix; see the 8.0 final report for per-game details.
