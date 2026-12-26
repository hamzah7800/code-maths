# Pseudo-3D Racer — source record

- Upstream repository: https://github.com/jakesgordon/javascript-racer
- Pinned commit: `3e8a060b5900755db27f899612a74a77427c853e`
- License: MIT (see `LICENSE` in this folder)
- Hosting: all files are copied into this repository and served locally. No build step, CDN script, API key or external runtime dependency is required.

## Local integration changes

Copied the v4.final.html demo as index.html and added viewport metadata.

## Verification

Loaded from the local static server under `/games/javascript-racer/` and exercised in headless Chromium with Playwright (menu or start action, gameplay input, and screenshot review). No uncaught game errors remained after the recorded fix; see the 8.0 final report for per-game details.
