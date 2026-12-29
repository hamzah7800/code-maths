// Netlify adapter for the existing Koma API handler.
// Keeps provider logic in api/proxy.js shared with the local PC server.
import apiHandler from '../../api/proxy.js';

export default async function handler(request, context) {
  const url = new URL(request.url);
  const headers = Object.fromEntries(request.headers.entries());
  const req = {
    method: request.method,
    headers,
    query: Object.fromEntries(url.searchParams.entries()),
    socket: { remoteAddress: context?.ip || 'netlify' }
  };

  let statusCode = 200;
  const responseHeaders = new Headers({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Range',
    'Vary': 'Origin',
    'Cross-Origin-Resource-Policy': 'cross-origin'
  });
  let responseBody = null;
  const res = {
    setHeader(name, value) { responseHeaders.set(name, String(value)); },
    getHeader(name) { return responseHeaders.get(name); },
    end(body = '') {
      responseBody = body === '' ? null : body;
    },
    get statusCode() { return statusCode; },
    set statusCode(value) { statusCode = Number(value) || 200; }
  };

  try {
    await apiHandler(req, res);
    const body = statusCode === 204 || statusCode === 304 ? null
      : ArrayBuffer.isView(responseBody)
        ? new Uint8Array(responseBody.buffer.slice(
            responseBody.byteOffset,
            responseBody.byteOffset + responseBody.byteLength
          ))
        : responseBody;
    return new Response(body, { status: statusCode, headers: responseHeaders });
  } catch (error) {
    console.error('Koma Netlify API adapter failed:', error);
    return Response.json(
      { error: 'Koma API adapter error.' },
      { status: 500, headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Range',
        'Vary': 'Origin',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      } }
    );
  }
}

