# Dino Dash — source record

- Upstream repository: https://github.com/KarthikNedunchezhiyan/google-chrome-dino
- Pinned commit: `318da0e4807db34165219675fd5861e4a86cfadf`
- License: MIT (see `LICENSE` in this folder)
- Hosting: all files are copied into this repository and served locally. No build step, CDN script, API key or external runtime dependency is required.

## Local integration changes

Copied the built gh-pages files (index.html, output.js, 1.output.js, style.css, assets). Removed the Google Analytics snippet. Copied LICENSE from the master branch.

## Verification

Loaded from the local static server under `/games/chrome-dino/` and exercised in headless Chromium with Playwright (menu or start action, gameplay input, and screenshot review). No uncaught game errors remained after the recorded fix; see the 8.0 final report for per-game details.
