# Bullet Hell — source record

- Upstream repository: https://github.com/selenebun/bullethell
- Pinned commit: `75173f8c37868ac7f30b886da6d28560e8e4418b`
- License: MIT (see `LICENSE` in this folder)
- Hosting: all files are copied into this repository and served locally. No build step, CDN script, API key or external runtime dependency is required.

## Local integration changes

Copied the complete static site unchanged.

## Verification

Loaded from the local static server under `/games/bullet-hell/` and exercised in headless Chromium with Playwright (menu or start action, gameplay input, and screenshot review). No uncaught game errors remained after the recorded fix; see the 8.0 final report for per-game details.
