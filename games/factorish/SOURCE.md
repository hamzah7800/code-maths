# Factorish — source record

- Upstream repository: https://github.com/msakuta/FactorishJS
- Pinned commit: `1078e008ce233d9f50d4163a835338bc07d77b7e`
- License: MIT (see `LICENSE` in this folder)
- Hosting: all files are copied into this repository and served locally. No build step, CDN script, API key or external runtime dependency is required.

## Local integration changes

Renamed FactorishJS.html to index.html and added viewport and title metadata.

## Verification

Loaded from the local static server under `/games/factorish/` and exercised in headless Chromium with Playwright (menu or start action, gameplay input, and screenshot review). No uncaught game errors remained after the recorded fix; see the 8.0 final report for per-game details.
