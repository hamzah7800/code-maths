/* Anix — optional licensed provider configuration.
 *
 * This file is loaded BEFORE providers.js / the Anix application. It is empty
 * by default on purpose: Anix only ships sources that work without invented
 * endpoints (Internet Archive playback, TVMaze metadata and your own
 * authorised Google Drive library).
 *
 * If you have written permission / a licence to embed a streaming provider,
 * add it here. Anix will validate the URL and only accept https:// URLs on the
 * hosts you list. Never put API secrets in this file — anything here is public
 * to every visitor. Use a server-side function for secret-bearing APIs.
 *
 * Provider object fields:
 *   id:        short unique id (a-z, 0-9, dot, dash, underscore)
 *   name:      display name
 *   enabled:   set true only for providers you are authorised to use
 *   hosts:     array of allowed embed hostnames (HTTPS only; no wildcards)
 *   licenceNote: short human-readable note about your permission
 *   resolve:   optional function ({ film }) => embed URL string or null
 *              (or use buildUrl / urlTemplate — see providers.js)
 *
 * Example (disabled — not a real endpoint):
 * {
 *   id: 'my-licensed-provider',
 *   name: 'My Licensed Provider',
 *   enabled: false,
 *   hosts: ['player.example.com'],
 *   licenceNote: 'Licensed embed; keep agreement reference here.',
 *   resolve: function (context) {
 *     return 'https://player.example.com/embed/' + encodeURIComponent(context.film.id);
 *   }
 * }
 */
window.ANIX_PROVIDER_CONFIG = {
  embedProviders: []
};
