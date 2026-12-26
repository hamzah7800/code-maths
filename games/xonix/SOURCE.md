# Xonix — source record

- Upstream repository: https://github.com/michelebucelli/xonix-js
- Pinned commit: `841e2667e92049482f9c54b2a08622bd7128ffc8`
- License: MIT (see `LICENSE.md` in this folder)
- Hosting: all files are copied into this repository and served locally. No build step, CDN script, API key or external runtime dependency is required.

## Local integration changes

Copied the static game unchanged and added viewport metadata.

## Verification

Loaded from the local static server under `/games/xonix/` and exercised in headless Chromium with Playwright (menu or start action, gameplay input, and screenshot review). No uncaught game errors remained after the recorded fix; see the 8.0 final report for per-game details.
