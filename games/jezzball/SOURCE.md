# Jezzball — source record

- Upstream repository: https://github.com/tassaron/jezzball-transgender
- Pinned commit: `265c9778d0b49c070841fa7203e11ae293be9cec`
- License: MIT (see `LICENSE` in this folder)
- Hosting: all files are copied into this repository and served locally. No build step, CDN script, API key or external runtime dependency is required.

## Local integration changes

Replaced the broken entry bundle reference with the ES module main.js that imports the included game modules.

## Verification

Loaded from the local static server under `/games/jezzball/` and exercised in headless Chromium with Playwright (menu or start action, gameplay input, and screenshot review). No uncaught game errors remained after the recorded fix; see the 8.0 final report for per-game details.
