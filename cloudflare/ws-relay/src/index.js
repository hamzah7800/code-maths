const encoder = new TextEncoder();
const TOKEN_TTL_SECONDS = 300;
const MAX_TARGET_URL_LENGTH = 4096;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
}

export function normaliseHost(value) {
  const host = String(value || "").toLowerCase().replace(/\.$/, "");
  if (!host || host.length > 253 || host.includes(":") || host.startsWith("[")
    || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)
    || host === "localhost" || host.endsWith(".localhost")
    || host.endsWith(".local") || host.endsWith(".internal")
    || host.endsWith(".test") || host.endsWith(".invalid")
    || host.endsWith(".example") || host.endsWith(".onion")) return "";
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) return "";
  return host;
}

export function parseWssTarget(raw, pageHost) {
  if (typeof raw !== "string" || raw.length < 8 || raw.length > MAX_TARGET_URL_LENGTH) return null;
  let target;
  try { target = new URL(raw); } catch { return null; }
  if (target.protocol !== "wss:" || target.username || target.password || target.hash) return null;
  if (target.port && target.port !== "443") return null;
  const host = normaliseHost(target.hostname);
  const sourceHost = normaliseHost(pageHost);
  if (!host || !sourceHost || host !== sourceHost) return null;
  target.protocol = "https:";
  target.port = "";
  return target;
}

function base64UrlToBytes(value) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(String(value || ""))) return null;
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/") + "=";
  try {
    const binary = atob(base64);
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

export async function verifyRelayTicket(ticket, pageHost, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  const keySecret = String(secret || "");
  const host = normaliseHost(pageHost);
  const parts = String(ticket || "").split(".");
  if (keySecret.length < 16 || !host || parts.length !== 2 || !/^\d{10}$/.test(parts[0])) return false;
  const expires = Number(parts[0]);
  if (!Number.isSafeInteger(expires) || expires <= nowSeconds || expires > nowSeconds + TOKEN_TTL_SECONDS + 30) return false;
  const signature = base64UrlToBytes(parts[1]);
  if (!signature) return false;
  try {
    const key = await crypto.subtle.importKey("raw", encoder.encode(keySecret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const payload = encoder.encode("cm-ws-v1|" + host + "|" + expires);
    return await crypto.subtle.verify("HMAC", key, signature, payload);
  } catch {
    return false;
  }
}

function safeCloseCode(code) {
  const n = Number(code);
  if (n === 1000 || (n >= 1001 && n <= 1014 && n !== 1004 && n !== 1005 && n !== 1006)
    || (n >= 3000 && n <= 4999)) return n;
  return 1011;
}

function closePeer(peer, code, reason) {
  try {
    if (peer && peer.readyState < WebSocket.CLOSING) {
      peer.close(safeCloseCode(code), String(reason || "Relay closed").slice(0, 100));
    }
  } catch {
    try { peer.close(1011, "Relay closed"); } catch {}
  }
}

function bridgeSockets(clientSocket, workerSocket, upstreamSocket) {
  clientSocket.binaryType = "arraybuffer";
  upstreamSocket.binaryType = "arraybuffer";
  workerSocket.accept({ allowHalfOpen: true });
  upstreamSocket.accept({ allowHalfOpen: true });

  let closed = false;
  const closeBoth = (source, destination, event) => {
    if (closed) return;
    closed = true;
    closePeer(destination, event && event.code, event && event.reason);
    closePeer(source, event && event.code, event && event.reason);
  };
  workerSocket.addEventListener("message", (event) => {
    try {
      if (upstreamSocket.readyState === WebSocket.OPEN) upstreamSocket.send(event.data);
    } catch {
      closeBoth(workerSocket, upstreamSocket, { code: 1011, reason: "Upstream send failed" });
    }
  });
  upstreamSocket.addEventListener("message", (event) => {
    try {
      if (workerSocket.readyState === WebSocket.OPEN) workerSocket.send(event.data);
    } catch {
      closeBoth(upstreamSocket, workerSocket, { code: 1011, reason: "Client send failed" });
    }
  });
  workerSocket.addEventListener("close", (event) => closeBoth(workerSocket, upstreamSocket, event));
  upstreamSocket.addEventListener("close", (event) => closeBoth(upstreamSocket, workerSocket, event));
  workerSocket.addEventListener("error", () => closeBoth(workerSocket, upstreamSocket, { code: 1011, reason: "Client socket error" }));
  upstreamSocket.addEventListener("error", () => closeBoth(upstreamSocket, workerSocket, { code: 1011, reason: "Upstream socket error" }));
}

async function handleWebSocket(request, env) {
  if (request.method !== "GET" || request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return json({ ok: false, error: "A WebSocket HTTP Upgrade is required.", code: "UPGRADE_REQUIRED" }, 426);
  }
  const secret = String(env.WEB_PROXY_SESSION_SECRET || "");
  if (secret.length < 16) {
    return json({ ok: false, error: "The shared proxy session secret has not been configured.", code: "RELAY_NOT_CONFIGURED" }, 503);
  }

  const requestUrl = new URL(request.url);
  const rawTarget = requestUrl.searchParams.get("url") || "";
  const pageHost = normaliseHost(requestUrl.searchParams.get("__ph") || "");
  const ticket = requestUrl.searchParams.get("__auth") || "";
  if (!pageHost || !await verifyRelayTicket(ticket, pageHost, secret)) {
    return json({ ok: false, error: "The short-lived relay authorisation is invalid or expired.", code: "RELAY_UNAUTHORISED" }, 403);
  }
  const target = parseWssTarget(rawTarget, pageHost);
  if (!target) {
    return json({ ok: false, error: "Only WSS connections to the authenticated page's exact hostname on port 443 are allowed.", code: "WS_TARGET_BLOCKED" }, 403);
  }

  const protocols = request.headers.get("Sec-WebSocket-Protocol") || "";
  if (protocols.length > 1024 || /[\r\n]/.test(protocols)) {
    return json({ ok: false, error: "Invalid WebSocket protocol header.", code: "BAD_PROTOCOL_HEADER" }, 400);
  }

  let upstreamResponse;
  try {
    const headers = new Headers({ Upgrade: "websocket", Origin: target.origin });
    if (protocols) headers.set("Sec-WebSocket-Protocol", protocols);
    upstreamResponse = await fetch(target.href, {
      method: "GET",
      headers,
      redirect: "manual",
      cache: "no-store",
    });
  } catch {
    return json({ ok: false, error: "The upstream WebSocket connection failed. Private and reserved destinations are blocked by the Workers runtime.", code: "UPSTREAM_CONNECT_FAILED" }, 502);
  }

  if (upstreamResponse.status !== 101 || !upstreamResponse.webSocket) {
    try { await upstreamResponse.body?.cancel(); } catch {}
    const code = upstreamResponse.status >= 300 && upstreamResponse.status < 400
      ? "UPSTREAM_REDIRECT_UNSUPPORTED"
      : "UPSTREAM_UPGRADE_REJECTED";
    return json({
      ok: false,
      error: code === "UPSTREAM_REDIRECT_UNSUPPORTED"
        ? "The upstream redirected its WebSocket handshake. Redirects are not followed by this relay."
        : "The upstream server did not accept the WebSocket upgrade.",
      code,
      upstreamStatus: upstreamResponse.status,
    }, 502);
  }

  const pair = new WebSocketPair();
  const [clientSocket, workerSocket] = Object.values(pair);
  const upstreamSocket = upstreamResponse.webSocket;
  try {
    bridgeSockets(clientSocket, workerSocket, upstreamSocket);
  } catch {
    closePeer(workerSocket, 1011, "Relay setup failed");
    closePeer(upstreamSocket, 1011, "Relay setup failed");
    return json({ ok: false, error: "The WebSocket relay could not be initialised.", code: "RELAY_SETUP_FAILED" }, 502);
  }

  const responseHeaders = new Headers();
  const selectedProtocol = upstreamResponse.headers.get("Sec-WebSocket-Protocol");
  if (selectedProtocol) responseHeaders.set("Sec-WebSocket-Protocol", selectedProtocol);
  return new Response(null, { status: 101, webSocket: clientSocket, headers: responseHeaders });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      const configured = String(env.WEB_PROXY_SESSION_SECRET || "").length >= 16;
      return json({
        ok: true,
        service: "Code Maths Cloudflare WebSocket Relay",
        version: "1.0.0",
        webSockets: configured,
        authentication: "short-lived HMAC ticket",
        targetPolicy: "same-host WSS only, port 443",
        cookiesForwarded: false,
      });
    }
    if (url.pathname === "/ws") return handleWebSocket(request, env);
    return json({ ok: false, error: "Not found.", code: "NOT_FOUND" }, 404);
  },
};

export const __workerInternals = Object.freeze({
  normaliseHost,
  parseWssTarget,
  verifyRelayTicket,
});
