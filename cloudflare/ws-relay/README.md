# Code Maths Cloudflare WebSocket relay

Optional relay for the Netlify-hosted Code Maths proxy. It uses the free workers.dev hostname; no custom domain or always-on server is required.

## Security and current scope

- Only wss:// targets on port 443 are accepted.
- The target hostname must exactly match the authenticated upstream page hostname.
- Each connection requires a five-minute HMAC ticket minted by the Netlify proxy.
- The Worker verifies tickets with the same WEB_PROXY_SESSION_SECRET already used by the proxy.
- No upstream cookies, login cookies, Authorization headers or page tokens are forwarded.
- Redirected WebSocket handshakes are rejected.
- Cloudflare Workers outbound Fetch protections block private/reserved DNS destinations and direct IP targets.
- This first version does not support cross-host socket endpoints, cookie-authenticated sockets, non-standard ports or plain ws://.

This is a restricted relay, not an unrestricted public WebSocket proxy. Local proxy-server.mjs and warp-gateway.mjs retain their existing relay implementations.

## Deploy on the free Cloudflare Workers plan

1. Create a free Cloudflare account and enable its workers.dev subdomain.
2. From the repository root, deploy:

   npx wrangler@latest deploy --config cloudflare/ws-relay/wrangler.jsonc

3. Add the Worker secret named WEB_PROXY_SESSION_SECRET. Its value must be exactly the same as the existing Netlify environment variable WEB_PROXY_SESSION_SECRET.

   CLI alternative:

   npx wrangler@latest secret put WEB_PROXY_SESSION_SECRET --config cloudflare/ws-relay/wrangler.jsonc

   Never put the secret in this repository, a Wrangler vars block or browser code.

4. Check the Worker health endpoint:

   curl https://code-maths-ws-relay.YOUR-ACCOUNT.workers.dev/health

   It must return JSON with "webSockets":true.

5. In the Netlify site environment variables, set:

   WEB_PROXY_WS_GATEWAY_URL=wss://code-maths-ws-relay.YOUR-ACCOUNT.workers.dev/ws

   Keep Netlify's existing WEB_PROXY_SESSION_SECRET unchanged. If it does not exist, set one strong random value in both Netlify and the Cloudflare Worker.

6. Trigger a new Netlify deploy and reopen proxy diagnostics.

Replace YOUR-ACCOUNT with the Cloudflare workers.dev account subdomain shown after deployment.

## Free-plan limits

Cloudflare's Free Workers plan currently includes 100,000 requests per UTC day and 10 ms CPU time per invocation. The initial WebSocket upgrade is a request; frames are relayed on the established connection. Connections can still be interrupted by runtime restarts or platform events, so applications should reconnect when appropriate.

## Service workers

Koma Reader already registers games/koma/service-worker.js. HZ OS now registers games/hz-os/sw.js on its own first-party HTTPS path. Both are same-origin application service workers.

This does not enable service-worker registration inside arbitrary third-party pages loaded in the proxy's opaque-origin sandbox. That remains unsupported without a separate wildcard site-origin domain.
