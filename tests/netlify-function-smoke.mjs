import assert from 'node:assert/strict';
import netlifyHandler from '../netlify/functions/proxy.mjs';

const health = await netlifyHandler(
  new Request('https://koma-reader-hz.netlify.app/api/proxy?type=health'),
  { ip: '127.0.0.99' }
);
assert.equal(health.status, 200);
assert.equal(health.headers.get('access-control-allow-origin'), '*');
const data = await health.json();
assert.equal(data.ok, true);
assert.equal(data.service, 'Koma API');

// The Netlify adapter must preserve binary image bodies, not stringify them.
const realFetch = globalThis.fetch;
globalThis.fetch = async input => {
  const url = String(input);
  if (url.includes('/at-home/server/')) {
    return new Response(JSON.stringify({
      baseUrl: 'https://uploads.mangadex.org',
      chapter: {
        hash: '0123456789abcdef',
        data: ['001.jpg'],
        dataSaver: ['001.jpg']
      }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (url.includes('uploads.mangadex.org/')) {
    return new Response(new Uint8Array([255, 216, 255, 217]), {
      status: 200,
      headers: { 'Content-Type': 'image/jpeg' }
    });
  }
  if (url.includes('api.mangadex.network/report')) return new Response('', { status: 200 });
  throw new Error('Unexpected test fetch URL: ' + url);
};

try {
  const image = await netlifyHandler(
    new Request('https://koma-reader-hz.netlify.app/api/proxy?type=page&chapterId=b04a42b5-b144-4b09-b34d-ba1490fb6200&page=0&filename=001.jpg&quality=data-saver'),
    { ip: '127.0.0.98' }
  );
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/jpeg');
  assert.equal(image.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual([...new Uint8Array(await image.arrayBuffer())], [255, 216, 255, 217]);
} finally {
  globalThis.fetch = realFetch;
}

const preflight = await netlifyHandler(
  new Request('https://koma-reader-hz.netlify.app/api/proxy?type=health', { method: 'OPTIONS' }),
  { ip: '127.0.0.97' }
);
assert.equal(preflight.status, 204);
assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

console.log('Netlify function smoke test passed: health, CORS, preflight, binary page bytes.');
