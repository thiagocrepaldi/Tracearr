// node --test addons/tailscale-location/
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { load, locate, register, serve } from './tailscale-location.mjs';

const CABIN = { city: 'Cabin', country: 'US', lat: 28.5, lon: -81.4 };
const LIST = [
  { cidr: '100.64.0.0/10', lookup: 'http://tailscale' },
  { cidr: '100.64.0.0/16', lookup: 'http://headscale' },
  { cidr: '10.1.0.0/24', place: CABIN },
];

void test('the most specific network answers', async () => {
  const networks = load(JSON.stringify(LIST));
  const asked = [];
  const ask = async (base, ip) => (asked.push([base, ip]), '203.0.113.7');
  assert.deepEqual(await locate(networks, '100.64.0.9', ask), { ip: '203.0.113.7' });
  assert.deepEqual(await locate(networks, '::ffff:100.99.0.9', ask), { ip: '203.0.113.7' });
  assert.deepEqual(asked, [
    ['http://headscale', '100.64.0.9'],
    ['http://tailscale', '100.99.0.9'],
  ]);
  assert.deepEqual(await locate(networks, '10.1.0.5', ask), { place: CABIN });
  for (const unknown of ['10.2.0.5', 'fd7a::1', '8.8.8.8'])
    assert.deepEqual(await locate(networks, unknown, ask), {});
  assert.deepEqual(await locate(networks, '100.64.0.9', async () => null), {});
});

void test('a wrong list does not start', () => {
  for (const bad of [
    '{',
    '[{"cidr": "10.0.0.0/8"}]',
    '[{"cidr": "10.0.0.0/99", "lookup": "http://x"}]',
    '[{"cidr": "x/8", "lookup": "http://x"}]',
  ])
    assert.throws(() => load(bad), undefined, bad);
});

void test('over HTTP', async () => {
  const server = serve(
    load(JSON.stringify([LIST[2], { cidr: '100.64.0.0/10', lookup: 'http://127.0.0.1:1' }]))
  );
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const post = async (body, path = '/location') => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: 'POST',
      body,
    });
    return [r.status, r.status === 200 ? await r.json() : null];
  };
  assert.deepEqual(await post('{"ip": "10.1.0.5"}'), [200, { place: CABIN }]);
  assert.deepEqual(await post('{"ip": "10.9.0.5"}'), [200, {}]);
  for (const bad of ['x', '{}', '[]', 'null', '{"ip": "x"}', `{"ip": "${'1'.repeat(5000)}"}`])
    assert.deepEqual(await post(bad), [400, null], bad);
  assert.deepEqual(await post('{"ip": "100.64.0.9"}'), [503, null]);
  assert.deepEqual(await post('{}', '/other'), [404, null]);
  server.closeAllConnections();
  server.close();
});

void test('registers with Tracearr', async () => {
  const seen = [];
  const tracearr = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      seen.push([req.url, req.headers.authorization, JSON.parse(body)]);
      res.writeHead(seen.length === 1 ? 200 : 401).end('{}');
    });
  });
  await new Promise((done) => tracearr.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${tracearr.address().port}/`;
  assert.equal(await register(base, 'secret', 'http://me:9934'), null);
  assert.deepEqual(seen[0], [
    '/api/v1/addons/register',
    'Bearer secret',
    { name: 'tailscale-location', url: 'http://me:9934', hooks: ['location'] },
  ]);
  assert.equal(await register(base, 'wrong', 'http://me:9934'), 'HTTP 401');
  tracearr.closeAllConnections();
  await new Promise((done) => tracearr.close(done));
  // The exact reason depends on whether Node still holds the old connection.
  assert.match(await register(base, 'secret', 'http://me:9934'), /^(ECONN|UND_ERR)/);
});
