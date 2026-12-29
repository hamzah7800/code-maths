/* HZ OS 0.1 Web Browser: opens a URL in a sandboxed iframe.
 * Many sites refuse to be embedded; in that case use Open in system browser. */
export async function render(container, ctx) {
  const { escapeHtml, getIcon } = ctx;
  let currentUrl = 'https://example.com';
  container.innerHTML =
    '<div class="app-view">' +
      '<div class="app-toolbar">' +
        '<input class="field browser-url" id="browserUrl" type="url" value="' + escapeHtml(currentUrl) + '" placeholder="https://example.com" aria-label="Web address">' +
        '<button class="btn small primary" type="button" id="browserGoBtn">' + getIcon('refresh', '', 14) + ' Go</button>' +
        '<button class="btn small" type="button" id="browserOpenSystemBtn">' + getIcon('download', '', 14) + ' Open in system browser</button>' +
        '<span class="grow"></span>' +
        '<span class="note" id="browserStatus" style="margin:0">Sandboxed browser view</span>' +
      '</div>' +
      '<div class="app-main browser-main">' +
        '<iframe id="browserFrame" class="browser-frame" sandbox="allow-scripts allow-forms allow-popups" referrerpolicy="no-referrer" title="Sandboxed web page"></iframe>' +
      '</div>' +
      '<p class="note" style="margin:8px 0 0">The frame is sandboxed and does not have same-origin access to HZ OS. Some websites block embedding and must be opened in the system browser.</p>' +
    '</div>';
  const urlInput = container.querySelector('#browserUrl');
  const frame = container.querySelector('#browserFrame');
  const status = container.querySelector('#browserStatus');
  function normalizeUrl(value) {
    const text = String(value == null ? '' : value).trim();
    if (!text) return '';
    if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return text;
    return 'https://' + text;
  }
  function loadUrl() {
    const next = normalizeUrl(urlInput.value);
    if (!next) { status.textContent = 'Enter a web address'; return; }
    currentUrl = next;
    urlInput.value = next;
    status.textContent = 'Loading ' + next;
    frame.src = next;
  }
  function openSystem() {
    const next = normalizeUrl(urlInput.value || currentUrl);
    if (!next) { status.textContent = 'Enter a web address'; return; }
    try { window.open(next, '_blank', 'noopener'); status.textContent = 'Opened in system browser'; }
    catch (error) { status.textContent = 'Could not open system browser'; }
  }
  container.querySelector('#browserGoBtn').addEventListener('click', loadUrl);
  container.querySelector('#browserOpenSystemBtn').addEventListener('click', openSystem);
  urlInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); loadUrl(); } });
  frame.addEventListener('load', () => { status.textContent = 'Loaded'; });
  frame.src = currentUrl;
  return {
    cleanup() {
      try { frame.src = 'about:blank'; } catch (error) {}
    }
  };
}
