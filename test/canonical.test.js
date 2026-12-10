// Moving to your own domain: links switch only once the domain reaches this app; then other addresses redirect.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { isolate } from './helpers.js';

isolate('canonical');
const c = await import('../src/canonical.js');
const { createServer } = await import('../server.js');
const server = createServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
after(() => { server.close(); delete process.env.RELAY_PUBLIC_URL; delete process.env.RENDER_EXTERNAL_URL; });
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const req = (host, method = 'GET') => ({ method, headers: { host } });

test('until the new domain answers from this app, links keep using Render’s address', async () => {
  c._reset();
  process.env.RENDER_EXTERNAL_URL = 'https://relay-pr.onrender.com';
  process.env.RELAY_PUBLIC_URL = 'https://ledelark.com/';
  assert.equal(c.pending(), true);
  assert.equal(c.publicBase(), 'https://relay-pr.onrender.com');
  let st = await c.checkCanonical({ fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(st.live, false); assert.match(st.error, /no answer/);
  st = await c.checkCanonical({ fetchImpl: async () => json({ ok: true, boot: 'someone-else' }) });
  assert.equal(st.live, false); assert.match(st.error, /not from this app/);
  st = await c.checkCanonical({ fetchImpl: async () => new Response('', { status: 301, headers: { location: 'https://www.ledelark.com/healthz' } }) });
  assert.equal(st.live, false); assert.match(st.error, /primary domain/, 'a redirect loop is never created');
  assert.equal(c.redirectFor(req('relay-pr.onrender.com'), new URL('https://relay-pr.onrender.com/about')), '');
});

test('once it does, links use it and pages on other addresses redirect there', async () => {
  const st = await c.checkCanonical({ fetchImpl: async () => json({ ok: true, boot: c.BOOT_ID }) });
  assert.equal(st.live, true);
  assert.equal(c.publicBase(), 'https://ledelark.com');
  assert.equal(c.redirectFor(req('relay-pr.onrender.com'), new URL('https://relay-pr.onrender.com/about?x=1')), 'https://ledelark.com/about?x=1');
  assert.equal(c.redirectFor(req('www.ledelark.com'), new URL('https://www.ledelark.com/')), 'https://ledelark.com/');
  for (const p of ['/api/me', '/webhooks/resend', '/healthz', '/r/abc']) assert.equal(c.redirectFor(req('relay-pr.onrender.com'), new URL(`https://relay-pr.onrender.com${p}`)), '', p);
  assert.equal(c.redirectFor(req('relay-pr.onrender.com', 'POST'), new URL('https://relay-pr.onrender.com/about/inquiry')), '');
  assert.equal(c.redirectFor(req('ledelark.com'), new URL('https://ledelark.com/about')), '');
});

test('one failed check doesn’t flip it back; three in a row do', async () => {
  const fail = async () => { throw new TypeError('fetch failed'); };
  await c.checkCanonical({ fetchImpl: fail });
  assert.equal(c.publicBase(), 'https://ledelark.com');
  await c.checkCanonical({ fetchImpl: fail }); await c.checkCanonical({ fetchImpl: fail });
  assert.equal(c.publicBase(), 'https://relay-pr.onrender.com');
});

test('end to end: the server checks the domain against itself, then redirects the old address', async () => {
  c._reset();
  process.env.RELAY_PUBLIC_URL = `http://127.0.0.1:${port}`;
  process.env.RENDER_EXTERNAL_URL = `http://localhost:${port}`;
  const before = await fetch(`http://localhost:${port}/about`, { redirect: 'manual' });
  assert.equal(before.status, 200, 'nothing redirects before the check');
  assert.equal((await c.checkCanonical()).live, true);
  const r = await fetch(`http://localhost:${port}/about?from=old`, { redirect: 'manual' });
  assert.equal(r.status, 301);
  assert.equal(r.headers.get('location'), `http://127.0.0.1:${port}/about?from=old`);
  assert.equal((await fetch(`http://localhost:${port}/healthz`, { redirect: 'manual' })).status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${port}/about`, { redirect: 'manual' })).status, 200);
  const { publicUrl } = await import('../src/auth.js');
  assert.equal(publicUrl({ headers: { host: `localhost:${port}` } }), `http://127.0.0.1:${port}`, 'sign-in and journalist links use the new address');
});
