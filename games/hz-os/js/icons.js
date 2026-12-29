/* HZ OS 0.1 minimal line icons (inline SVG, no external assets). */
const P = {
  files: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  store: '<path d="M4 8h16l-1.2 11a2 2 0 0 1-2 1.8H7.2a2 2 0 0 1-2-1.8Z"/><path d="M8 8V6a4 4 0 0 1 8 0v2"/><path d="M9 12h6"/>',
  games: '<path d="M7 8h10a5 5 0 0 1 4.7 6.7l-.7 2a2.4 2.4 0 0 1-4.3.6L15 15H9l-1.7 2.3a2.4 2.4 0 0 1-4.3-.6l-.7-2A5 5 0 0 1 7 8Z"/><path d="M8 11v3M6.5 12.5h3"/><circle cx="15.5" cy="11.5" r=".8"/><circle cx="17.5" cy="13.5" r=".8"/>',
  wasm: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/><path d="M9.5 10.5h5M12 10.5v4"/>',
  webgl: '<path d="M12 2 3 7v10l9 5 9-5V7Z"/><path d="M3 7l9 5 9-5M12 12v10"/><path d="M7.5 10.2V14"/>',
  linux: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M12 15h5"/>',
  minecraft: '<path d="M4 7 12 3l8 4v10l-8 4-8-4Z"/><path d="M4 7l8 4 8-4M12 11v10M8 9.5l4 2 4-2"/>',
  wine: '<path d="M7 3h10l-1 7a4 4 0 0 1-8 0Z"/><path d="M12 14v6M8 20h8"/><path d="M8 7h8"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1"/><circle cx="12" cy="12" r="7"/>',
  about: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
  calculator: '<rect x="5" y="2" width="14" height="20" rx="2"/><rect x="8" y="5" width="8" height="4" rx="1"/><path d="M8 13h1M12 13h1M16 13h.01M8 17h1M12 17h1M16 17h.01"/>',
  notes: '<path d="M5 3h10l4 4v14H5Z"/><path d="M15 3v4h4M8 11h8M8 15h8M8 19h5"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  file: '<path d="M6 2h8l4 4v16H6Z"/><path d="M14 2v4h4"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  star: '<path d="m12 3 2.8 5.8 6.2.9-4.5 4.3 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.7l6.2-.9Z"/>',
  play: '<path d="M7 4l13 8-13 8Z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16Z"/><path d="M13 7l4 4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.7"/><path d="M20 4v7h-7"/>',
  disconnect: '<path d="M9 7V4M15 7V4M7 7h10v5a5 5 0 0 1-10 0ZM12 17v4M4 4l16 16"/>',
  fullscreen: '<path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/>',
  gamepad: '<path d="M7 8h10a5 5 0 0 1 4.7 6.7l-.7 2a2.4 2.4 0 0 1-4.3.6L15 15H9l-1.7 2.3a2.4 2.4 0 0 1-4.3-.6l-.7-2A5 5 0 0 1 7 8Z"/>',
  chip: '<rect x="7" y="7" width="10" height="10" rx="1"/><path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4"/>',
  monitor: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  java: '<path d="M8 16c-2 1-1 3 1 3h6c2 0 3-2 1-3"/><path d="M9 12c-1 2 1 3 3 3s4-1 3-3"/><path d="M12 3c2 3-1 4 1 7M15 4c1 2-1 3 0 5"/>',
  shield: '<path d="M12 2 4 5v6c0 5 3.5 9 8 11 4.5-2 8-6 8-11V5Z"/><path d="M9 12l2 2 4-4"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M13 15h4"/>',
  browser: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'
};
export function getIcon(name, cls = '', size = 20) {
  const body = P[name] || P.file;
  return `<svg class="hz-icon ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
export function iconMarkup(name, cls = '', size = 20) { return getIcon(name, cls, size); }
export const ICON_NAMES = Object.keys(P);
