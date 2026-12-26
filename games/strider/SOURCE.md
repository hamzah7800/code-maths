# Strider — source record

- Upstream repository: https://github.com/kenamick/strider
- Pinned commit: `9b6f1c56c66b25a87a21d8b558d94b0432b1bb58`
- License: MIT (see `LICENSE` in this folder)
- Hosting: all files are copied into this repository and served locally. No build step, CDN script, API key or external runtime dependency is required.

## Local integration changes

Built game.js by concatenating src/traps.js, loader.js, menu.js and game.js in the order used by the repository Gruntfile; cleaned index.html script tags accordingly.

## Verification

Loaded from the local static server under `/games/strider/` and exercised in headless Chromium with Playwright (menu or start action, gameplay input, and screenshot review). No uncaught game errors remained after the recorded fix; see the 8.0 final report for per-game details.
