# Factors Game — source record

- Upstream repository: https://github.com/mnito/factors-game
- Pinned commit: `aba7558f6aab203a2cc991ac4ae6da2439ef9aaa`
- License: MIT (see `LICENSE` in this folder)
- Hosting: all files are copied into this repository and served locally. No build step, CDN script, API key or external runtime dependency is required.

## Local integration changes

Copied the built static game unchanged and added viewport metadata.

## Verification

Loaded from the local static server under `/games/factors-game/` and exercised in headless Chromium with Playwright (menu or start action, gameplay input, and screenshot review). No uncaught game errors remained after the recorded fix; see the 8.0 final report for per-game details.
