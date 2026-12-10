// Researched journalists' addresses stay with Relay until you pick that journalist for a campaign.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { isolate } from './helpers.js';

isolate('reveal');
process.env.RELAY_AUTH = 'on';
process.env.RELAY_OWNER_EMAIL = 'owner@relay.example';
const auth = await import('../src/auth.js');
const relay = await import('../src/index.js');
const dir = await import('../src/engine/directory.js');
const { importContactsCsv } = await import('../src/engine/contacts.js');
const { runAsUser } = await import('../src/store.js');
const { createServer } = await import('../server.js');
const server = createServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); delete process.env.RELAY_AUTH; delete process.env.RELAY_OWNER_EMAIL; });

auth.findOrCreateUser({ email: 'owner@relay.example' });
const user = auth.findOrCreateUser({ email: 'pr@startup.example' });
dir.mergeResearch({ journalists: [
  { name: 'Aaron Mehta', outlet: 'Breaking Defense', domain: 'breakingdefense.com', emails: [{ address: 'amehta@breakingmedia.com', source: 'https://breakingdefense.com/author/aaron-mehta' }], articles: [{ title: 'OMB chief still wants $1.5T for defense', url: 'https://breakingdefense.com/2026/12/omb', date: '2026-12-08' }] },
] }, { beats: ['defense'] });
await runAsUser(user.id, () => importContactsCsv('name,email,outlet\nJo Park,jo@cityride.example.org,City Ride'));
const cookie = auth.createSession({ headers: {} }, user).split(';')[0];
const call = async (path, { method = 'GET', body } = {}) => {
  const r = await fetch(`${base}${path}`, { method, headers: { cookie, origin: base, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  try { return { status: r.status, body: JSON.parse(text) }; } catch { return { status: r.status, body: text }; }
};
const row = async (q = '') => (await call(`/api/people?q=${encodeURIComponent(q)}`)).body.rows;

test('the list says an address is on file, without showing it; your own list shows as usual', async () => {
  const rows = await row();
  const aaron = rows.find((r) => r.name === 'Aaron Mehta');
  assert.equal(aaron.email, '');
  assert.equal(aaron.addressHidden, true);
  assert.equal(aaron.emailDomain, 'breakingmedia.com');
  assert.equal(aaron.emailSource, '', 'where it was published would give it away');
  assert.equal(rows.find((r) => r.name === 'Jo Park').email, 'jo@cityride.example.org');
});

test('the address can’t be fished out by search, the card or an export', async () => {
  assert.equal((await row('amehta')).length, 0, 'not by the address itself');
  assert.equal((await row('Aaron')).length, 1, 'by name, yes');
  const card = (await call(`/api/people/${encodeURIComponent('j:aaron-mehta@breakingdefense.com')}/card`)).body;
  assert.equal(card.person.email, ''); assert.equal(card.person.addressHidden, true);
  const csv = (await call('/api/people/export.csv')).body;
  assert.doesNotMatch(String(csv), /amehta@/);
  assert.equal((await call('/api/directory')).status, 403, 'the raw directory is for the administrator');
});

test('adding him to a campaign isn’t enough: the address appears once you approve the campaign, and stays', async () => {
  const brief = { ...relay.SAMPLE_BRIEF, news: 'Northwind Aero wins a $40 million Air Force contract for drone detection radar.', org: 'Northwind Aero' };
  const c = (await call('/api/campaigns', { method: 'POST', body: { brief, research: false } })).body;
  const patched = (await call(`/api/campaigns/${c.id}`, { method: 'PATCH', body: { selection: { add: ['j:aaron-mehta@breakingdefense.com'] } } })).body;
  const t = patched.targets.find((x) => x.name === 'Aaron Mehta');
  assert.ok(t, 'he is on the media list');
  assert.equal(t.email, ''); assert.equal(t.addressHidden, true); assert.equal(t.emailDomain, 'breakingmedia.com');
  const got = (await call(`/api/campaigns/${c.id}`)).body;
  assert.doesNotMatch(JSON.stringify(got), /amehta@breakingmedia\.com/, 'not in the media list, pitches, follow-ups or tailoring');
  assert.doesNotMatch(String((await call(`/api/campaigns/${c.id}/media-list.csv`)).body), /amehta@/);
  assert.equal((await row()).find((r) => r.name === 'Aaron Mehta').addressHidden, true);

  const approved = (await call(`/api/campaigns/${c.id}/approve`, { method: 'POST', body: {} })).body;
  assert.equal(approved.targets.find((x) => x.name === 'Aaron Mehta').email, 'amehta@breakingmedia.com');
  assert.equal((await row()).find((r) => r.name === 'Aaron Mehta').email, 'amehta@breakingmedia.com');
  // Editing the list afterwards un-approves the campaign, but what you've chosen stays visible.
  await call(`/api/campaigns/${c.id}`, { method: 'PATCH', body: { selection: { remove: ['j:aaron-mehta@breakingdefense.com'] } } });
  assert.equal((await row()).find((r) => r.name === 'Aaron Mehta').email, 'amehta@breakingmedia.com');
});

test('the example campaign never reveals anyone', async () => {
  const other = auth.findOrCreateUser({ email: 'example@else.example' });
  const ck = auth.createSession({ headers: {} }, other).split(';')[0];
  const ex = await (await fetch(`${base}/api/campaigns`, { method: 'POST', headers: { cookie: ck, origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ example: true }) })).json();
  assert.equal(ex.example, true);
  await fetch(`${base}/api/campaigns/${ex.id}`, { method: 'PATCH', headers: { cookie: ck, origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ selection: { add: ['j:aaron-mehta@breakingdefense.com'] } }) });
  const ap = await (await fetch(`${base}/api/campaigns/${ex.id}/approve`, { method: 'POST', headers: { cookie: ck, origin: base, 'content-type': 'application/json' }, body: '{}' })).json();
  assert.doesNotMatch(JSON.stringify(ap), /amehta@breakingmedia\.com/);
  const rows = (await (await fetch(`${base}/api/people`, { headers: { cookie: ck } })).json()).rows;
  assert.equal(rows.find((r) => r.name === 'Aaron Mehta').addressHidden, true);
});

test('another account hasn’t picked him, so it still sees only “address on file”', async () => {
  const other = auth.findOrCreateUser({ email: 'b@else.example' });
  const c2 = auth.createSession({ headers: {} }, other).split(';')[0];
  const rows = (await (await fetch(`${base}/api/people`, { headers: { cookie: c2 } })).json()).rows;
  assert.equal(rows.find((r) => r.name === 'Aaron Mehta').addressHidden, true);
});
