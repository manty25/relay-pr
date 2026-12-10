// Accounts: email link/code and Google sign-in, sessions, and each user's campaigns kept private.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolate } from './helpers.js';

const dir = isolate('auth');
// Data from before accounts existed: it should move to the first account.
fs.mkdirSync(path.join(dir, 'campaigns', 'cmp_legacy1'), { recursive: true });
fs.writeFileSync(path.join(dir, 'campaigns', 'cmp_legacy1', 'campaign.json'), JSON.stringify({ id: 'cmp_legacy1', name: 'Old campaign', status: 'ready', mode: 'test', createdAt: '2026-01-01T00:00:00Z' }));
fs.writeFileSync(path.join(dir, 'contacts.json'), JSON.stringify([{ id: 'k1', name: 'Old Contact', email: 'old@news.example', outlet: 'News', domain: 'news.example', beats: [], tags: [] }]));

process.env.RELAY_AUTH = 'on';
const auth = await import('../src/auth.js');
const { createServer } = await import('../server.js');
const server = createServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
process.env.RELAY_PUBLIC_URL = base;
after(() => { server.close(); delete process.env.RELAY_AUTH; });

const outbox = [];
auth.setMailer(async (m) => { outbox.push(m); });
const req = async (p, { cookie, body, method, headers = {} } = {}) => {
  const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), redirect: 'manual', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, body: ct.includes('json') ? await res.json() : await res.text() };
};
const sid = (r) => (r.headers.get('set-cookie') || '').split(';')[0];

async function signInByCode(email) {
  const s = await req('/auth/email', { body: { email, next: '/#/campaigns' } });
  assert.equal(s.status, 200);
  const mail = outbox.at(-1);
  assert.equal(mail.to, email.toLowerCase());
  const code = mail.subject.match(/(\d{6})/)[1];
  const v = await req('/auth/email/verify', { body: { email, code } });
  assert.equal(v.status, 200);
  assert.equal(v.body.next, '/#/campaigns');
  assert.match(v.headers.get('set-cookie'), /relay_sid=.+; Path=\/; HttpOnly; SameSite=Lax/);
  return sid(v);
}

test('signed out: the API refuses, the app redirects to sign-in, the sign-in page is public', async () => {
  assert.equal((await req('/api/campaigns')).status, 401);
  const home = await req('/');
  assert.equal(home.status, 200, 'visitors get the About page at the front door');
  assert.match(home.body, /Press coverage, <em>without<\/em> the agency/);
  assert.match(home.body, /href="\/login">Sign in/);
  const old = await req('/index.html');
  assert.equal(old.status, 302); assert.equal(old.headers.get('location'), '/login');
  const login = await req('/login');
  assert.equal(login.status, 200); assert.match(login.body, /Sign in/);
  assert.deepEqual((await req('/auth/config')).body, { required: true, google: false, email: true });
});

test('email sign-in by code; the first account takes over the data from before accounts', async () => {
  const a = await signInByCode('Ana@Example.com');
  const me = await req('/api/me', { cookie: a });
  assert.equal(me.body.user.email, 'ana@example.com');
  assert.equal(me.body.admin, true, 'first account is the owner');
  const list = await req('/api/campaigns', { cookie: a });
  assert.deepEqual(list.body.map((c) => c.id), ['cmp_legacy1']);
  const people = await req('/api/people?source=list', { cookie: a });
  assert.ok(people.body.rows.some((p) => p.name === 'Old Contact'));
});

test('a second user sees none of the first user’s campaigns or contacts, and can’t open them', async () => {
  const b = await signInByCode('ben@example.org');
  const me = await req('/api/me', { cookie: b });
  assert.equal(me.body.admin, false);
  assert.deepEqual((await req('/api/campaigns', { cookie: b })).body, []);
  assert.equal((await req('/api/campaigns/cmp_legacy1', { cookie: b })).status, 404);
  assert.ok(!(await req('/api/people?source=list', { cookie: b })).body.rows.some((p) => p.name === 'Old Contact'));
});

test('sign-in link works once; wrong codes are limited; sign-out ends the session', async () => {
  await req('/auth/email', { body: { email: 'cara@example.net' } });
  const link = outbox.at(-1).text.match(/(http\S+\/auth\/email\/link\?t=\S+)/)[1];
  assert.ok(link.startsWith(base), 'link uses the configured public address');
  const r1 = await fetch(link, { redirect: 'manual' });
  assert.equal(r1.status, 302);
  const c = sid(r1);
  assert.equal((await req('/api/me', { cookie: c })).body.user.email, 'cara@example.net');
  const r2 = await fetch(link, { redirect: 'manual' });
  assert.match(r2.headers.get('location'), /^\/login\?error=/, 'used links don’t work twice');
  await req('/auth/email', { body: { email: 'dan@example.net' } });
  for (let i = 0; i < 5; i++) assert.equal((await req('/auth/email/verify', { body: { email: 'dan@example.net', code: '000000' } })).status, 400);
  const right = outbox.at(-1).subject.match(/(\d{6})/)[1];
  assert.equal((await req('/auth/email/verify', { body: { email: 'dan@example.net', code: right } })).status, 400, 'locked after 5 wrong tries');
  await req('/auth/logout', { cookie: c, method: 'POST' });
  assert.equal((await req('/api/me', { cookie: c })).status, 401);
});

test('Google sign-in (state + PKCE), and allow-listed sign-ups', async () => {
  process.env.GOOGLE_CLIENT_ID = 'cid'; process.env.GOOGLE_CLIENT_SECRET = 'csecret';
  const start = await req('/auth/google?next=/%23/journalists');
  const to = new URL(start.headers.get('location'));
  assert.equal(to.origin + to.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(to.searchParams.get('redirect_uri'), `${base}/auth/google/callback`);
  assert.equal(to.searchParams.get('code_challenge_method'), 'S256');
  const calls = [];
  const fake = async (url, init) => { calls.push({ url: String(url), body: String(init?.body || '') }); return String(url).includes('token') ? new Response('{"access_token":"at"}') : new Response(JSON.stringify({ sub: 'g-1', email: 'eve@gmail.com', email_verified: true, name: 'Eve' })); };
  const r = await auth.googleFinish({ headers: {} }, { code: 'abc', state: to.searchParams.get('state') }, fake);
  assert.equal(r.user.email, 'eve@gmail.com'); assert.equal(r.next, '/#/journalists');
  assert.match(calls[0].body, /code_verifier=/);
  await assert.rejects(auth.googleFinish({ headers: {} }, { code: 'abc', state: to.searchParams.get('state') }, fake), /too long or was already used/);
  process.env.RELAY_ALLOWED_EMAILS = '@acme.com, boss@other.com';
  assert.equal(auth.allowed('x@acme.com'), true); assert.equal(auth.allowed('boss@other.com'), true); assert.equal(auth.allowed('z@else.com'), false);
  delete process.env.RELAY_ALLOWED_EMAILS; delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET;
});

test('changes from another site are refused; the operator password acts as the owner', async () => {
  const a = await signInByCode('ana@example.com');
  assert.equal((await req('/api/campaigns', { cookie: a, body: { brief: { news: 'x' } }, headers: { origin: 'https://evil.example' } })).status, 403);
  process.env.RELAY_PASSWORD = 'op-pass';
  const basic = { authorization: 'Basic ' + Buffer.from('x:op-pass').toString('base64') };
  assert.equal((await req('/api/campaigns', { headers: basic })).status, 401, 'a password a browser remembers is not enough');
  const front = await req('/', { headers: basic });
  assert.equal(front.status, 200); assert.doesNotMatch(front.body, /app\.js/, 'a remembered password still doesn’t open the app');
  const op = await req('/api/campaigns', { headers: { ...basic, 'x-relay-operator': '1' } });
  assert.deepEqual(op.body.map((c) => c.id), ['cmp_legacy1']);
  delete process.env.RELAY_PASSWORD;
});

test('Admin: the owner sees overview, users, research and system; others are refused; categories can be edited', async () => {
  const a = await signInByCode('ana@example.com');
  const b = await signInByCode('ben@example.org');
  for (const p of ['overview', 'users', 'research', 'system', 'database.csv']) {
    assert.equal((await req(`/api/admin/${p}`, { cookie: a })).status, 200, p);
    assert.equal((await req(`/api/admin/${p}`, { cookie: b })).status, 403, p);
  }
  const ov = (await req('/api/admin/overview', { cookie: a })).body;
  assert.equal(ov.growth.length, 30);
  assert.ok(Array.isArray(ov.attention) && ov.attention.every((x) => ['critical', 'warning', 'info'].includes(x.level)));
  assert.ok(ov.users.total >= 2);
  const users = (await req('/api/admin/users', { cookie: a })).body;
  assert.ok(users.rows.some((u) => u.email === 'ana@example.com' && u.admin && u.campaigns >= 1));
  assert.ok(!JSON.stringify(users).includes('sessions'));
  const upd = await req('/api/harvest/categories', { cookie: a, body: { update: { id: 'legal', label: 'Legal and law firms', phrases: ['law firms', 'legal tech', 'litigation'] } } });
  const legal = upd.body.coverage.rows.find((r) => r.id === 'legal');
  assert.equal(legal.label, 'Legal and law firms'); assert.deepEqual(legal.phrases, ['law firms', 'legal tech', 'litigation']);
  assert.equal((await req('/api/harvest/categories', { cookie: b, body: { remove: 'legal' } })).status, 403);
  const st = (await req('/api/status', { cookie: b })).body;
  assert.equal(st.apollo, undefined, 'users never see the address lookup service');
});

test('signed in, the front page is the app, and Sign in on the About page goes straight to it', async () => {
  const c = await signInByCode('front@door.example');
  const home = await req('/', { cookie: c });
  assert.equal(home.status, 200);
  assert.match(home.body, /app\.js/, 'the app, not the About page');
  const login = await req('/login?next=/%23/campaigns', { cookie: c });
  assert.equal(login.status, 302);
  assert.equal(login.headers.get('location'), '/#/campaigns');
  assert.equal((await req('/login?next=//evil.example', { cookie: c })).headers.get('location'), '/', 'only this site');
});
