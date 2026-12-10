// The public About page and its inquiry form: stored for the admin, emailed to the owner, protected from abuse.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { isolate } from './helpers.js';

isolate('about');
process.env.RELAY_AUTH = 'on';
process.env.RELAY_OWNER_EMAIL = 'owner@relay.example';
const auth = await import('../src/auth.js');
const { listInquiries } = await import('../src/engine/inquiries.js');
const { createServer } = await import('../server.js');
const sent = [];
const server = createServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
auth.setMailer(async (m) => { sent.push(m); });
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); delete process.env.RELAY_AUTH; delete process.env.RELAY_OWNER_EMAIL; });
const post = (body, ip = '10.0.0.1') => fetch(`${base}/about/inquiry`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body) });

test('the About page is public, and the sign-in page links to it', async () => {
  const r = await fetch(`${base}/about`, { redirect: 'manual' });
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /Press coverage, <em>without<\/em> the agency/);
  assert.match(html, /id="inquiry"/);
  assert.match(await (await fetch(`${base}/login`)).text(), /href="\/about"/);
  assert.equal((await fetch(`${base}/api/admin/inquiries`)).status, 401, 'the inbox itself needs the admin');
});

test('an inquiry is stored and emailed to the owner, with reply-to set to the visitor', async () => {
  const r = await post({ name: 'Mia Chen', email: 'Mia@Acme.example', company: 'Acme', topic: 'team', message: 'Can our agency run campaigns for five clients?' });
  assert.equal(r.status, 200);
  const [q] = listInquiries();
  assert.equal(q.email, 'mia@acme.example'); assert.equal(q.topic, 'team'); assert.equal(q.status, 'new');
  assert.ok(!('ip' in q) && q.ipHash.length === 12, 'no raw IP kept');
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'owner@relay.example');
  assert.equal(sent[0].replyTo, 'mia@acme.example');
  assert.match(sent[0].subject, /Using Relay for a team or agency — Mia Chen/);
  assert.match(sent[0].text, /five clients/);
});

test('missing details are explained; bots and floods are turned away', async () => {
  assert.match((await (await post({ name: '', email: 'a@b.co', message: 'Hello there, a question' })).json()).error, /name/);
  assert.match((await (await post({ name: 'A', email: 'nope', message: 'Hello there, a question' })).json()).error, /email/);
  assert.match((await (await post({ name: 'A', email: 'a@b.co', message: 'hi' })).json()).error, /more/);
  const before = listInquiries().length;
  assert.equal((await post({ name: 'Bot', email: 'bot@spam.example', message: 'Buy cheap links now please', website: 'http://spam.example' })).status, 200);
  assert.equal(listInquiries().length, before, 'the hidden field catches bots silently');
  for (let i = 0; i < 5; i++) assert.equal((await post({ name: 'F', email: 'f@x.co', message: `Message number ${i} here` }, '10.0.0.9')).status, 200);
  assert.equal((await post({ name: 'F', email: 'f@x.co', message: 'One message too many' }, '10.0.0.9')).status, 429);
});

test('the admin sees inquiries and marks them handled; the overview flags new ones', async () => {
  const owner = auth.findOrCreateUser({ email: 'owner@relay.example' });
  const cookie = auth.createSession({ headers: {} }, owner).split(';')[0];
  const h = { cookie, origin: base, 'content-type': 'application/json' };
  const ov = await (await fetch(`${base}/api/admin/overview`, { headers: h })).json();
  assert.ok(ov.inquiriesNew >= 1);
  assert.ok(ov.attention.some((a) => /new inquir/.test(a.title)));
  const list = await (await fetch(`${base}/api/admin/inquiries`, { headers: h })).json();
  const mia = list.rows.find((q) => q.name === 'Mia Chen');
  assert.equal(list.inbox, 'owner@relay.example');
  const r = await fetch(`${base}/api/admin/inquiries`, { method: 'POST', headers: h, body: JSON.stringify({ id: mia.id, status: 'done' }) });
  assert.equal((await r.json()).status, 'done');
  const someone = auth.findOrCreateUser({ email: 'user@else.example' });
  const c2 = auth.createSession({ headers: {} }, someone).split(';')[0];
  assert.equal((await fetch(`${base}/api/admin/inquiries`, { headers: { cookie: c2 } })).status, 403);
});
