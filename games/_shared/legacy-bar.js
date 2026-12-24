/* Code Maths Arcade — small shared Hub / Restart dock for the legacy games.
   Loaded only by the older standalone games that do not use GameKit. */
(function () {
  'use strict';
  if (window.__cmArcadeBar) return;
  window.__cmArcadeBar = true;

  var CSS = [
    '.cm-arcade-bar{position:fixed;top:10px;left:10px;z-index:2147483000;display:flex;align-items:center;gap:3px;padding:4px;border-radius:999px;border:1px solid rgba(150,200,255,.3);background:rgba(6,15,30,.82);box-shadow:0 8px 22px rgba(0,0,0,.32);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif}',
    '.cm-arcade-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:30px;padding:5px 10px;border:0;border-radius:999px;background:transparent;color:#eaf4ff;font:700 11.5px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;text-decoration:none;white-space:nowrap;cursor:pointer;touch-action:manipulation}',
    '.cm-arcade-btn svg{width:14px;height:14px;flex:0 0 auto}',
    '.cm-arcade-btn:hover{background:rgba(56,189,248,.2);color:#fff}',
    '.cm-arcade-btn:active{transform:scale(.96)}',
    '.cm-arcade-btn:focus-visible{outline:2px solid #7dd3fc;outline-offset:1px}',
    '@media (max-width:560px){.cm-arcade-btn span{display:none}.cm-arcade-btn{padding:7px 9px;min-height:32px}}'
  ].join('');
  var style = document.createElement('style');
  style.id = 'cm-arcade-bar-style';
  style.textContent = CSS;
  document.head.appendChild(style);

  var bar = document.createElement('div');
  bar.className = 'cm-arcade-bar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Game controls');
  bar.innerHTML =
    '<a class="cm-arcade-btn" href="../../index.html" title="Back to games hub" aria-label="Back to games hub">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11 12 4l8 7"/><path d="M6 10v10h12V10"/></svg>' +
      '<span>Hub</span></a>' +
    '<button type="button" class="cm-arcade-btn" data-cm-restart title="Restart game" aria-label="Restart game">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>' +
      '<span>Restart</span></button>';
  (document.body || document.documentElement).appendChild(bar);
  bar.querySelector('[data-cm-restart]').addEventListener('click', function () {
    window.location.reload();
  });
})();
