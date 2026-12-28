/* HZ OS 0.1 catalogue data for the web games library and App Store. */
export const GAME_CATEGORIES = ['All', 'Arcade', 'Puzzle', 'Action', 'Strategy', 'Sports'];

export const GAMES = [
  {
    id: 'byte-runner', title: 'Byte Runner', category: 'Arcade', tags: ['arcade', 'reflex', 'gamepad'],
    description: 'A small canvas runner: collect data bits, dodge errors and beat your best score. Supports keyboard, touch and gamepads.',
    url: './embedded/byte-runner.html', embedded: true, originalUrl: 'games/hz-os/embedded/byte-runner.html',
    thumb: './assets/thumbs/byte-runner.svg', controls: 'Arrows / WASD, touch, gamepad', version: '1.0.0'
  },
  {
    id: '2048', title: '2048', category: 'Puzzle', tags: ['puzzle', 'numbers'],
    description: 'Slide numbered tiles and merge matching pairs to reach 2048. Existing Code Maths canvas game embedded in a sandbox.',
    url: '../2048/index.html', embedded: false, originalUrl: 'games/2048/index.html',
    thumb: './assets/thumbs/2048.svg', controls: 'Arrow keys / swipe', version: '1.0.0'
  },
  {
    id: 'chess', title: 'Chess', category: 'Strategy', tags: ['strategy', 'board'],
    description: 'Two-player chess on a canvas board with legal moves. Existing Code Maths game embedded in a sandbox.',
    url: '../chess/index.html', embedded: false, originalUrl: 'games/chess/index.html',
    thumb: './assets/thumbs/chess.svg', controls: 'Mouse / touch', version: '1.0.0'
  },
  {
    id: 'astray', title: 'Astray Maze', category: 'Puzzle', tags: ['puzzle', 'maze'],
    description: 'Guide the character through a 3D maze. Existing Code Maths game embedded in a sandbox.',
    url: '../astray/index.html', embedded: false, originalUrl: 'games/astray/index.html',
    thumb: './assets/thumbs/astray.svg', controls: 'Arrow keys', version: '1.0.0'
  },
  {
    id: 'classic-pool', title: 'Classic Pool', category: 'Sports', tags: ['sports', 'pool'],
    description: 'Aim, set power and pot the balls on a canvas pool table. Existing Code Maths game embedded in a sandbox.',
    url: '../classic-pool/index.html', embedded: false, originalUrl: 'games/classic-pool/index.html',
    thumb: './assets/thumbs/classic-pool.svg', controls: 'Mouse / touch', version: '1.0.0'
  },
  {
    id: 'brick-breaker', title: 'Brick Breaker', category: 'Arcade', tags: ['arcade', 'action'],
    description: 'Bounce the ball and clear every brick. Existing Code Maths game embedded in a sandbox.',
    url: '../brick-breaker/index.html', embedded: false, originalUrl: 'games/brick-breaker/index.html',
    thumb: './assets/thumbs/brick-breaker.svg', controls: 'Mouse / arrows', version: '1.0.0'
  }
];

export function getGame(id) { return GAMES.find((game) => game.id === id) || null; }

export const STORE_CATEGORIES = ['All', 'Games', 'Native Linux applications', 'Utilities', 'Productivity', 'Development', 'Entertainment', 'Browsers'];

export const STORE_ITEMS = [
  {
    id: 'notes', name: 'HZ Notes', kind: 'web-app', category: 'Productivity', version: '1.0.0', appId: 'notes', icon: 'notes',
    description: 'Write and keep notes in IndexedDB. No credentials or passwords.',
    details: 'A small installable web app. Notes stay in this browser profile on this device. It is not a native Linux package.'
  },
  {
    id: 'calculator', name: 'HZ Calculator', kind: 'web-app', category: 'Utilities', version: '1.0.0', appId: 'calculator', icon: 'calculator',
    description: 'A local calculator web app with a keypad and safe expression parser.',
    details: 'Runs in the browser with JavaScript. No eval and no network access.'
  },
  {
    id: 'byte-runner', name: 'Byte Runner', kind: 'web-game', category: 'Games', version: '1.0.0', gameId: 'byte-runner', icon: 'games',
    description: 'Canvas runner game with keyboard, touch and gamepad controls.',
    details: 'Installs a desktop shortcut and adds the game to your installed games. Runs in a sandboxed iframe with no access to native files or tokens.'
  },
  {
    id: '2048', name: '2048', kind: 'web-game', category: 'Games', version: '1.0.0', gameId: '2048', icon: 'games',
    description: 'The classic sliding tile puzzle from the Code Maths games hub.',
    details: 'Runs in a sandboxed iframe in the Web Games app. It cannot access HZ OS native files.'
  },
  {
    id: 'astray', name: 'Astray Maze', kind: 'web-game', category: 'Games', version: '1.0.0', gameId: 'astray', icon: 'games',
    description: 'Maze game from the Code Maths games hub.',
    details: 'Runs in a sandboxed iframe in the Web Games app.'
  },
  {
    id: 'firefox', name: 'Firefox', kind: 'native-package', category: 'Browsers', version: 'host package', packageId: 'firefox', icon: 'store',
    description: 'Native Linux web browser package. Requires the HZ OS native runtime and your host package manager.',
    details: 'Native packages are installed only after explicit confirmation and only through the host package manager detected by the native runtime. Browser-only mode cannot install Linux packages. Administrator rights are never granted silently.'
  },
  {
    id: 'gimp', name: 'GIMP', kind: 'native-package', category: 'Entertainment', version: 'host package', packageId: 'gimp', icon: 'store',
    description: 'Native image editor package for compatible Linux hosts.',
    details: 'Installed through the host package manager with explicit approval. Requires a configured native runtime.'
  },
  {
    id: 'vlc', name: 'VLC', kind: 'native-package', category: 'Entertainment', version: 'host package', packageId: 'vlc', icon: 'store',
    description: 'Native media player package for compatible Linux hosts.',
    details: 'Installed through the host package manager with explicit approval.'
  },
  {
    id: 'htop', name: 'htop', kind: 'native-package', category: 'Utilities', version: 'host package', packageId: 'htop', icon: 'store',
    description: 'Interactive process viewer package for Linux.',
    details: 'Installed through the host package manager with explicit approval.'
  },
  {
    id: 'code', name: 'VS Code', kind: 'native-package', category: 'Development', version: 'host package', packageId: 'code', icon: 'store',
    description: 'Native code editor package (package id code) for compatible Linux hosts.',
    details: 'Installed through the host package manager with explicit approval.'
  },
  {
    id: 'libreoffice', name: 'LibreOffice', kind: 'native-package', category: 'Productivity', version: 'host package', packageId: 'libreoffice', icon: 'store',
    description: 'Native office suite package for compatible Linux hosts.',
    details: 'Installed through the host package manager with explicit approval.'
  },
  {
    id: 'supertuxkart', name: 'SuperTuxKart', kind: 'native-package', category: 'Games', version: 'host package', packageId: 'supertuxkart', icon: 'games',
    description: 'Native Linux racing game package. Labelled separately from browser games.',
    details: 'Installed through the host package manager with explicit approval. Launching requires the native runtime.'
  },
  {
    id: 'google-chrome', name: 'Google Chrome', kind: 'native-package', category: 'Browsers', version: 'host package', packageId: 'google-chrome-stable', icon: 'store',
    description: 'Google Chrome stable browser for supported x86-64 Linux hosts.',
    details: 'Installed from the official Google Chrome stable Linux package after explicit approval. Supported on x86-64 Linux, WSL2 and Crostini where the native runtime runs. HZ OS detects the real executable and never installs silently.'
  },
  {
    id: 'wine-runner', name: 'Wine .exe / .bat Runner', kind: 'wine-compatible', category: 'Utilities', version: '0.1.0', appId: 'wine', icon: 'wine',
    description: 'Wine-compatible helper for running your own .exe files and reviewed .bat scripts on Linux.',
    details: 'No Windows applications, downloads or Microsoft files are included. Opens the HZ OS Wine & BAT app. It shows BAT source and requires explicit confirmation before execution; Linux shell scripts are distinguished and never run as BAT.'
  }
];

export function getStoreItem(id) { return STORE_ITEMS.find((item) => item.id === id) || null; }
export const PACKAGE_IDS = STORE_ITEMS.filter((item) => item.kind === 'native-package').map((item) => item.packageId);

export const NATIVE_KEYWORDS = ['native', 'linux', 'wine', 'minecraft', 'java', 'bat'];
