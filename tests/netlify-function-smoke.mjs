import assert from 'node:assert/strict';
import netlifyHandler from '../netlify/functions/proxy.mjs';

const response = await netlifyHandler(
  new Request('https://koma-reader-hz.netlify.app/api/proxy?type=health'),
  { ip: '127.0.0.99' }
);
assert.equal(response.status, 200);
const data = await response.json();
assert.equal(data.ok, true);
assert.equal(data.service, 'Koma API');
console.log('Netlify function smoke test passed: same-origin /api/proxy health endpoint.');
