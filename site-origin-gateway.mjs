// Standalone isolated site-origin gateway for real service-worker registration and native cookies.
// Usage: PROXY_SITE_DOMAIN=proxy.example.com PROXY_SITE_SCHEME=https PROXY_SITE_PORT=8790 node site-origin-gateway.mjs
// For local development: PROXY_SITE_DOMAIN=localhost node site-origin-gateway.mjs
// Put a TLS reverse proxy (with a wildcard certificate for *.proxy.example.com) in front in production.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSiteOriginServer, siteOriginConfigFromEnv } from './proxy-lib/site-origin.mjs';

export function startSiteOriginGateway(options = {}) {
  const config = siteOriginConfigFromEnv(options.env || process.env);
  if (!config.enabled) throw new Error('PROXY_SITE_DOMAIN is required to start the site-origin gateway.');
  const gateway = createSiteOriginServer({ config });
  return new Promise((resolve, reject) => {
    gateway.server.once('error', reject);
    gateway.server.listen(config.port, config.bind, () => resolve({ ...gateway, listenPort: gateway.server.address().port }));
  });
}

const isMain = (() => {
  try { return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
})();

if (isMain) {
  const config = siteOriginConfigFromEnv();
  if (!config.enabled) {
    console.error('PROXY_SITE_DOMAIN is required. Example: PROXY_SITE_DOMAIN=localhost node site-origin-gateway.mjs');
    process.exitCode = 1;
  } else {
    const gateway = createSiteOriginServer({ config });
    gateway.server.on('error', (error) => {
      console.error('Site-origin gateway error:', error.message);
      process.exitCode = 1;
    });
    gateway.server.listen(config.port, config.bind, () => {
      console.log(`Code Maths site-origin gateway listening on ${config.bind}:${config.port}`);
      console.log(`Public origin pattern: ${config.scheme}://s-<base32-host>.${config.domain}${config.publicPort && !(config.scheme === 'https' && config.publicPort === 443) && !(config.scheme === 'http' && config.publicPort === 80) ? ':' + config.publicPort : ''}/`);
      console.log('Service workers can register here on a real origin. This listener is an HTTP reverse proxy; terminate wildcard TLS in front of it for production.');
    });
    const shutdown = () => {
      try { gateway.server.close(() => process.exit(0)); } catch { process.exit(0); }
      setTimeout(() => process.exit(0), 1500).unref();
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  }
}
