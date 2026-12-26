# Classic 8-Ball Pool — source record

- Upstream repository: https://github.com/henshmi/Classic-Pool-Game
- Pinned commit: `f60e9b824648faabe1d931e9116b20333559da2a`
- License: MIT (see `LICENSE.txt` in this folder)
- Hosting: all files are copied into this repository and served locally. No build step, CDN script, API key or external runtime dependency is required.

## Local integration changes

Copied the complete static site unchanged, including assets and scripts.

## Verification

Loaded from the local static server under `/games/classic-pool/` and exercised in headless Chromium with Playwright (menu or start action, gameplay input, and screenshot review). No uncaught game errors remained after the recorded fix; see the 8.0 final report for per-game details.
