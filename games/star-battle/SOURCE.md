# Star Battle — source record

- Upstream repository: https://github.com/gd4Ark/star-battle
- Pinned commit: `b600e9e91012886f6273d6b3c91d6ab83b5eecad`
- License: MIT (see `LICENSE` in this folder)
- Hosting: all files are copied into this repository and served locally. No build step, CDN script, API key or external runtime dependency is required.

## Local integration changes

Copied the complete static site (index.html, css, js, img, sound) without changes.

## Verification

Loaded from the local static server under `/games/star-battle/` and exercised in headless Chromium with Playwright (menu or start action, gameplay input, and screenshot review). No uncaught game errors remained after the recorded fix; see the 8.0 final report for per-game details.
