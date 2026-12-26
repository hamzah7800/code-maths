# Anti-PacMan — source record

- Upstream repository: https://github.com/vmikhav/AntiPacMan
- Pinned commit: `3e1ff995596022ec4f42bd6d2bbc1d1429e83c5b`
- License: MIT (see `LICENSE` in this folder)
- Hosting: all files are copied into this repository and served locally. No build step, CDN script, API key or external runtime dependency is required.

## Local integration changes

Copied the complete static site unchanged.

## Verification

Loaded from the local static server under `/games/anti-pacman/` and exercised in headless Chromium with Playwright (menu or start action, gameplay input, and screenshot review). No uncaught game errors remained after the recorded fix; see the 8.0 final report for per-game details.
